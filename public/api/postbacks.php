<?php
// Keep raw survey outcomes for audit and quota history. A verified reversal
// changes the payable result, never the original callback or a paid voucher.
function vmhPostbackDb(): PDO {
    static $ready;
    if ($ready) return $ready;
    $db = getDbConnection();
    if (!$db) throw new RuntimeException('No receipt store');
    $db->exec("CREATE TABLE IF NOT EXISTS smr_postback_settings (
        identity_key VARCHAR(128) PRIMARY KEY, setting_value TEXT NOT NULL
    )");
    $indexes = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql' ? ', INDEX receipt_due(due_at), INDEX receipt_lookup(lookup_key)' : '';
    $db->exec("CREATE TABLE IF NOT EXISTS smr_survey_receipts (
        attempt CHAR(64) PRIMARY KEY, txn CHAR(32) NOT NULL UNIQUE,
        partner VARCHAR(128) NOT NULL, study_ref VARCHAR(128) NOT NULL, respondent VARCHAR(255) NOT NULL,
        buyer VARCHAR(128) NOT NULL, original_id VARCHAR(128) NOT NULL, lookup_key CHAR(64) NOT NULL,
        outcome INTEGER NOT NULL, vendor_rate DECIMAL(14,4), recorded_at BIGINT NOT NULL,
        rejected_at BIGINT, delivered INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0,
        due_at BIGINT, lease_until BIGINT NOT NULL DEFAULT 0 $indexes
    )");
    return $ready = $db;
}

function vmhReceiptQuery(PDO $db, string $sql, array $params = []): PDOStatement {
    $q = $db->prepare($sql);
    $q->execute($params);
    return $q;
}

function vmhPostbackSetting(PDO $db, string $key): ?string {
    $v = vmhReceiptQuery($db, 'SELECT setting_value FROM smr_postback_settings WHERE identity_key=?', [$key])->fetchColumn();
    return $v === false ? null : (string)$v;
}

function vmhPostbackEndpoint(PDO $db, string $partner): string {
    $configured = vmhPostbackSetting($db, 'vendor:'.strtolower($partner));
    if ($configured !== null) return $configured;
    return (string)(vmhLegacyPartner($db, $partner)['endpoint'] ?? '');
}

function vmhLegacyPartner(PDO $db, string $partner): array {
    global $DATA_DIR;
    try {
        $v = vmhReceiptQuery($db, 'SELECT * FROM vendor WHERE vendor_id=? OR vendor_code=? LIMIT 1', [$partner,$partner])->fetch(PDO::FETCH_ASSOC);
    } catch (Throwable $e) { $v = null; }
    if (!$v && !empty($DATA_DIR)) {
        foreach (json_decode((string)@file_get_contents($DATA_DIR.'/vendors.json'), true) ?: [] as $item) {
            if (($item['vendor_id'] ?? $item['vendor_code'] ?? '') === $partner) { $v = $item; break; }
        }
    }
    return ['endpoint'=>!empty($v['s2s_enabled']) ? ($v['s2s_endpoint'] ?? '') : '',
            'secret'=>$v['secret_key'] ?? null, 'id'=>$v['vendor_id'] ?? $partner];
}

// Resolve again at delivery and pin the validated public address to this request.
function vmhPostbackTarget(string $url): ?array {
    if (strlen($url) > 2048 || !filter_var($url, FILTER_VALIDATE_URL) || str_contains($url, '\\')) return null;
    $parts = parse_url($url);
    $host = strtolower($parts['host'] ?? '');
    if (($parts['scheme'] ?? '') !== 'https' || ($parts['port'] ?? 443) !== 443 ||
        isset($parts['user']) || isset($parts['pass']) || isset($parts['fragment']) ||
        !preg_match('/^[a-z0-9.-]+\.[a-z]{2,}$/D', $host) || !filter_var($host, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME)) return null;
    foreach (gethostbynamel($host) ?: [] as $ip) {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)
            && (!defined('FILTER_FLAG_GLOBAL_RANGE') || filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_GLOBAL_RANGE))
            && !preg_match('/^(?:100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\.|19[28]\.(?:0\.0|18|19)\.|22[4-9]\.|23\d\.)/', $ip))
            return [$host,$ip];
    }
    return null;
}

function vmhSendReceipt(string $url, array $payload): bool {
    $target = vmhPostbackTarget($url);
    if (!$target) return false;
    [$host,$ip] = $target;
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RESOLVE => ["$host:443:$ip"], CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_FOLLOWLOCATION => false, CURLOPT_PROXY => '', CURLOPT_TIMEOUT_MS => 2500,
        CURLOPT_CONNECTTIMEOUT_MS => 1200, CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode($payload, JSON_THROW_ON_ERROR),
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Idempotency-Key: '.$payload['eventId']],
        CURLOPT_WRITEFUNCTION => static fn($handle,$data) => strlen($data),
    ]);
    $ok = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return $ok && $status >= 200 && $status < 300;
}

function vmhReceiptKey(string $vendor, string $ref, string $uid): string {
    return hash('sha256', json_encode([strtolower(trim($vendor)),trim($ref),trim($uid)], JSON_THROW_ON_ERROR));
}

function vmhReceiptPayload(array $row, array $vendor): array {
    $reversal = $row['rejected_at'] !== null && (int)$row['delivered'] === 1;
    $status = $reversal ? 5 : (int)$row['outcome'];
    $rate = $row['vendor_rate'] === null ? null : (float)$row['vendor_rate'];
    $uid = $row['respondent'];
    return [
        'supplierId'=>$vendor['id'], 'projectId'=>$row['study_ref'], 'respondentId'=>$uid,
        'transactionId'=>$row['txn'], 'eventId'=>$row['txn'].'-'.$status, 'status'=>$status,
        'event'=>[1=>'complete',2=>'terminate',3=>'overquota',4=>'security',5=>'rejected'][$status],
        'cpi'=>$rate, 'currency'=>'USD',
        'amount'=>$status === 1 ? $rate : ($reversal && $rate !== null ? -$rate : 0),
        'timestamp'=>(int)($reversal ? $row['rejected_at'] : $row['recorded_at']),
        'hash'=>isset($vendor['secret']) ? computeSha3Hash($uid, $vendor['secret']) : computeSha3Hash($uid)
    ];
}

// A short database lease protects against simultaneous callbacks and retry jobs.
// Keep the original complete ahead of its reversal even if the first POST failed.
function vmhDeliverReceipt(PDO $db, string $txn, ?callable $send = null): void {
    $send ??= 'vmhSendReceipt';
    for ($i=0; $i<2; $i++) {
        $now = time();
        if (!vmhReceiptQuery($db, 'UPDATE smr_survey_receipts SET lease_until=? WHERE txn=? AND due_at<=? AND lease_until<=?',
            [$now+60,$txn,$now,$now])->rowCount()) return;
        $r = vmhReceiptQuery($db, 'SELECT * FROM smr_survey_receipts WHERE txn=?', [$txn])->fetch(PDO::FETCH_ASSOC);
        $url = vmhPostbackEndpoint($db, $r['partner']);
        $payload = vmhReceiptPayload($r, vmhLegacyPartner($db, $r['partner']));
        $ok = $url !== '' && $send($url, $payload);
        if (!$ok) {
            $delay = min(21600, 60 * (2 ** min(9, (int)$r['tries'])));
            vmhReceiptQuery($db, 'UPDATE smr_survey_receipts SET lease_until=0,tries=tries+1,due_at=? WHERE txn=?',
                [$now+$delay,$txn]);
            return;
        }
        $delivered = $payload['status'] === 5 ? 2 : 1;
        vmhReceiptQuery($db, 'UPDATE smr_survey_receipts SET lease_until=0,tries=0,
            due_at=CASE WHEN rejected_at IS NOT NULL AND delivered=0 THEN ? ELSE NULL END,delivered=? WHERE txn=?',
            [$now,$delivered,$txn]);
    }
}

function vmhFlushReceipts(?string $txn = null): void {
    try {
        if (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
        elseif (function_exists('litespeed_finish_request')) litespeed_finish_request();
        $db = vmhPostbackDb();
        $ids = $txn ? [$txn] : vmhReceiptQuery($db, 'SELECT txn FROM smr_survey_receipts
            WHERE due_at<=? AND lease_until<=? ORDER BY due_at LIMIT 5', [time(),time()])->fetchAll(PDO::FETCH_COLUMN);
        foreach ($ids as $id) vmhDeliverReceipt($db, $id);
    } catch (Throwable $e) { error_log('Postback delivery deferred.'); }
}

function vmhReceiptStudy(PDO $db, string $ref, string $raw): array {
    $live = json_decode((string)@file_get_contents(vmhRouteCache()), true);
    $study = $live['byId'][$ref] ?? null;
    if (!$study) {
        $history = json_decode((string)@file_get_contents(vmhStudyHistory()), true);
        $study = $history[$ref] ?? [];
    }
    $source = $study['source'] ?? '';
    $original = (string)($study['id'] ?? $raw);
    if (str_starts_with($source, 'partner:')) return [strtoupper(substr($source,8)), $original];
    if ($source === 'zamplia' || stripos($study['client'] ?? '', 'zamplia') === 0) {
        $matches = [];
        foreach (getActiveClientsForMarketplace(false) as $c) {
            if (strtolower($c['api_type'] ?? '') === 'zamplia' || str_contains(strtolower($c['client_code'] ?? ''), 'zamp'))
                $matches[] = $c['client_code'];
        }
        if (count($matches) === 1) return [strtoupper($matches[0]), $original];
    }
    if ($source === 'project' || !str_starts_with($ref, 'VMH-S')) {
        try {
            $buyer = vmhReceiptQuery($db, 'SELECT c.client_code FROM projects p JOIN client c ON c.id=p.client_id
                WHERE p.project_id=?', [$original])->fetchColumn();
            if ($buyer) return [strtoupper($buyer), $original];
        } catch (Throwable $e) {}
        // Staff-created studies can exist only in the secondary project directory.
        $projects = vmhSupabaseReq('GET','smr_projects?select=client_id&project_id=eq.'.rawurlencode($original).'&limit=2');
        $cid = $projects['data'][0]['client_id'] ?? null;
        if (!empty($projects['ok']) && count($projects['data']) === 1 && $cid && ctype_digit((string)$cid)) {
            $client = vmhSupabaseReq('GET','smr_clients?select=client_code&id=eq.'.(int)$cid.'&limit=1');
            if (!empty($client['data'][0]['client_code'])) return [strtoupper($client['data'][0]['client_code']),$original];
        }
    }
    return ['', $original]; // No verified owner means no client-initiated reversal.
}

function vmhReceiptRate(PDO $db, string $vendor, string $ref, string $raw): ?float {
    // Never fall back to the buyer's CPI or the vendor's current default.
    try {
        $rows = vmhReceiptQuery($db, 'SELECT project_id,vendor_cpi,entry_link FROM vendor_allotments
            WHERE vendor_id=? AND (project_id IN (?,?) OR entry_link LIKE ?)', [$vendor,$raw,$ref,'%/project/'.$ref.'?%'])->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) { $rows = []; }
    if (!$rows) {
        $query = 'smr_vendor_allotments?select=project_id,vendor_cpi,entry_link&vendor_id=eq.'.rawurlencode($vendor);
        if (preg_match('/^[a-zA-Z0-9_-]+$/D',$raw) && preg_match('/^[a-zA-Z0-9_-]+$/D',$ref)) {
            $query .= '&or=('.rawurlencode("project_id.eq.$raw,project_id.eq.$ref,entry_link.like.*/project/$ref?*").')';
        }
        $resp = vmhSupabaseReq('GET', $query);
        $rows = !empty($resp['ok']) ? $resp['data'] : [];
    }
    $rates = [];
    foreach ($rows as $a) {
        if (!is_array($a)) continue;
        $id = (string)($a['project_id'] ?? '');
        if (preg_match('~/project/([^/?]+)~', $a['entry_link'] ?? '', $m) && str_starts_with($m[1], 'VMH-')) {
            if (rawurldecode($m[1]) !== $ref) continue;
        } elseif ($id !== $ref && $id !== $raw) continue;
        $rates[] = $a['vendor_cpi'] ?? null;
    }
    return count($rates) === 1 && is_numeric($rates[0]) && $rates[0] >= 0 ? round((float)$rates[0],4) : null;
}

function vmhStoreReceipt(PDO $db, string $vendor, string $ref, string $uid, string $buyer, string $raw,
                         int $status, ?float $rate, bool $enabled): string {
    $key = vmhReceiptKey($vendor,$ref,$uid);
    $txn = bin2hex(random_bytes(16));
    $now = time();
    try {
        vmhReceiptQuery($db, 'INSERT INTO smr_survey_receipts
            (attempt,txn,partner,study_ref,respondent,buyer,original_id,lookup_key,outcome,vendor_rate,recorded_at,due_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [$key,$txn,$vendor,$ref,$uid,$buyer,$raw,
                vmhReceiptKey($buyer,$raw,$uid),$status,$rate,$now,$enabled ? $now : null]);
    } catch (PDOException $e) {
        if ((string)$e->getCode() !== '23000') throw $e;
        $saved = vmhReceiptQuery($db, 'SELECT txn FROM smr_survey_receipts WHERE attempt=?', [$key])->fetchColumn();
        if (!$saved) throw $e;
        return $saved;
    }
    vmhNotifyChange();
    return $txn;
}

function vmhRecordReceipt(string $vendor, string $ref, string $raw, string $uid, string $outcome, ?array $lead, bool $final = true): ?string {
    $status = ['complete'=>1,'terminate'=>2,'overquota'=>3,'security'=>4][$outcome] ?? 0;
    if (!$lead || !$status || !$vendor || $vendor === 'Direct' || !$ref || $ref === 'VMH' || vmhIsPlaceholderUid($uid)
        || vmhTestOutcome($uid,$lead) || preg_match('/^(?:test|sandbox|simulation|preview)\b/i', $lead['reason'] ?? '')
        || strcasecmp((string)($lead['vendor_code'] ?? $lead['vendor_id'] ?? ''),$vendor) !== 0
        || !in_array((string)($lead['project_id'] ?? ''), [$ref,$raw],true)
        || (string)($lead['uid'] ?? $lead['lead_id'] ?? $lead['username'] ?? '') !== $uid) return null;
    try {
        $db = vmhPostbackDb();
        [$buyer,$original] = vmhReceiptStudy($db,$ref,$raw);
        $rate = vmhReceiptRate($db,$vendor,$ref,$original);
        $enabled = $final && vmhPostbackEndpoint($db,$vendor) !== '';
        $txn = vmhStoreReceipt($db,$vendor,$ref,$uid,$buyer,$original,$status,$rate,$enabled);
        if ($enabled) register_shutdown_function('vmhFlushReceipts',$txn);
        return $txn;
    } catch (Throwable $e) {
        error_log('Could not persist survey receipt.');
        return null;
    }
}

function vmhRejectReceipt(PDO $db, string $buyer, string $key, array $body): array {
    $hash = vmhPostbackSetting($db,'client:'.strtolower($buyer));
    if (!$buyer || !$key || !$hash || !hash_equals($hash,hash('sha256',$key))) return [403,'Invalid rejection credentials.'];
    $txn = trim((string)($body['transactionId'] ?? ''));
    $uid = trim((string)($body['respondentId'] ?? $body['uid'] ?? $body['rid'] ?? ''));
    $pid = trim((string)($body['projectId'] ?? $body['pid'] ?? ''));
    if (!$txn && (!$uid || !$pid)) return [400,'Supply transactionId or projectId and respondentId.'];
    $rows = vmhReceiptQuery($db, 'SELECT * FROM smr_survey_receipts WHERE buyer=? AND outcome=1 AND '
        .($txn ? 'txn=?' : 'lookup_key=?').' LIMIT 2', [$buyer,$txn ?: vmhReceiptKey($buyer,$pid,$uid)])->fetchAll(PDO::FETCH_ASSOC);
    if (count($rows) !== 1) return [409,'A unique confirmed completion is required.'];
    $row = $rows[0];
    if (($uid && $uid !== $row['respondent']) || ($pid && $pid !== $row['original_id'])) return [409,'Receipt mismatch.'];
    if (vmhReverseComplete($db,$row['txn'])) vmhNotifyChange();
    return [200,$row['txn']];
}

// Both the authenticated client webhook and the verified supplier report use this transition.
function vmhReverseComplete(PDO $db, string $txn): bool {
    return vmhReceiptQuery($db, 'UPDATE smr_survey_receipts SET rejected_at=?,
        due_at=CASE WHEN delivered=1 THEN ? ELSE due_at END WHERE txn=? AND outcome=1 AND rejected_at IS NULL',
        [time(),time(),$txn])->rowCount() === 1;
}

function vmhPostbackReply(int $status, array $result): never {
    header('Cache-Control: private, no-store');
    header('Content-Type: application/json');
    http_response_code($status);
    echo json_encode(['success'=>$status === 200]+$result);
    exit;
}

function vmhHandlePostback(string $route, string $method, array $body): never {
    if ($method !== 'POST') vmhPostbackReply(405,['error'=>'POST required.']);
    try {
        if ($route === 's2s/rejection') {
            $key = $_SERVER['HTTP_X_VMH_REJECTION_KEY'] ?? '';
            if (!$key) vmhPostbackReply(403,['error'=>'Rejection key required.']);
            [$status,$value] = vmhRejectReceipt(vmhPostbackDb(), strtoupper(trim((string)($body['client'] ?? ''))), $key, $body);
            if ($status !== 200) vmhPostbackReply($status,['error'=>$value]);
            register_shutdown_function('vmhFlushReceipts',$value);
            vmhPostbackReply(200,['transactionId'=>$value,'event'=>'rejected']);
        }
        if ($route === 'survey/recorded-outcome') {
            // Hash-route callbacks are saved by the browser. Only dispatch the persisted result.
            $vendor = trim((string)($body['vendor'] ?? ''));
            $uid = trim((string)($body['uid'] ?? ''));
            $ref = trim((string)($body['ref'] ?? ''));
            $raw = trim((string)($body['project'] ?? ''));
            if (!$uid || !$vendor || !$ref || vmhTestOutcome($uid,$body) || vmhIsPlaceholderUid($uid)
                || !preg_match('/^VMH[A-Z0-9_-]+$/iD',$ref) || !preg_match('/^[a-z0-9_-]+$/iD',$raw))
                vmhPostbackReply(400,['error'=>'Invalid receipt.']);
            if ($raw !== $ref && vmhPublicStudy($raw) !== $ref) vmhPostbackReply(409,['error'=>'Study mismatch.']);
            $lead = vmhSupabaseFindLead($uid,$raw,$ref,$vendor);
            if (!$lead || empty($lead['created_at']) || strtotime($lead['created_at']) < time()-86400)
                vmhPostbackReply(409,['error'=>'No recent attempt.']);
            $outcome = ['complete'=>'complete','terminate'=>'terminate','overquota'=>'overquota','security'=>'security'][strtolower($lead['status'] ?? '')] ?? '';
            if (!$outcome || $outcome !== ($body['outcome'] ?? '')) vmhPostbackReply(409,['error'=>'Outcome not confirmed.']);
            if ($outcome === 'terminate') {
                require_once __DIR__.'/supply.php';
                if (vmhNextAssignment($vendor,$uid,[$ref,$raw])) {
                    vmhRecordReceipt($vendor,$ref,$raw,$uid,$outcome,$lead,false);
                    vmhPostbackReply(200,[]);
                }
            }
            $saved = vmhRecordReceipt($vendor,$ref,$raw,$uid,$outcome,$lead);
            vmhPostbackReply($saved ? 200 : 503,[]);
        }
        if ($route === 'partner/receipts') {
            $db = vmhPostbackDb();
            $items = $body['items'] ?? [];
            if (!is_array($items) || count($items)>500) vmhPostbackReply(400,['error'=>'Invalid batch.']);
            $keys = [];
            foreach ($items as $i) {
                if (!isset($i['vendor'],$i['ref'],$i['uid'])) vmhPostbackReply(400,['error'=>'Invalid receipt lookup.']);
                $keys[] = vmhReceiptKey((string)$i['vendor'],(string)$i['ref'],(string)$i['uid']);
            }
            $found = [];
            $staff = vmhStaffInventory();
            if ($keys) {
                $q = vmhReceiptQuery($db, 'SELECT attempt,txn,rejected_at,vendor_rate FROM smr_survey_receipts WHERE attempt IN ('
                    .implode(',',array_fill(0,count($keys),'?')).')',$keys);
                foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
                    $found[$r['attempt']] = ['rejected'=>$r['rejected_at'] !== null] +
                        ($staff ? ['transaction_id'=>$r['txn'],'receipt_cpi'=>$r['vendor_rate']] : []);
                }
            }
            vmhPostbackReply(200,['data'=>array_map(fn($k)=>$found[$k] ?? null,$keys)]);
        }
        $isClient = $route === 'client/rejection-key';
        if (!vmhStaffInventory($isClient ? 6 : 8)) vmhPostbackReply(403,['error'=>'Integration permission required.']);
        $code = trim((string)($body['code'] ?? ''));
        if (!preg_match('/^[A-Za-z0-9_.-]{1,100}$/D',$code)) vmhPostbackReply(400,['error'=>'Invalid code.']);
        $db = vmhPostbackDb();
        if ($isClient) {
            $rows = vmhSupabaseReq('GET','smr_clients?select=client_code&client_code=eq.'.rawurlencode($code).'&limit=1');
            if (($rows['data'][0]['client_code'] ?? '') !== $code) vmhPostbackReply(404,['error'=>'Unknown client.']);
            $key = bin2hex(random_bytes(32));
            $id = 'client:'.strtolower($code);
            $value = hash('sha256',$key);
        } else {
            $id = 'vendor:'.strtolower($code);
            if (($body['action'] ?? '') === 'read') {
                $url = vmhPostbackEndpoint($db,$code);
                $pending = vmhReceiptQuery($db,'SELECT COUNT(*) FROM smr_survey_receipts WHERE partner=? AND due_at IS NOT NULL AND tries>0',[$code])->fetchColumn();
                vmhPostbackReply(200,['enabled'=>$url !== '','host'=>parse_url($url, PHP_URL_HOST) ?: '', 'retrying'=>(int)$pending]);
            }
            $value = trim((string)($body['endpoint'] ?? ''));
            if (($body['action'] ?? '') === 'disable') $value = '';
            elseif (($body['action'] ?? '') !== 'save' || !vmhPostbackTarget($value))
                vmhPostbackReply(400,['error'=>'Enter a public HTTPS endpoint using port 443.']);
            $rows = vmhSupabaseReq('GET','smr_vendors?select=vendor_code&vendor_code=eq.'.rawurlencode($code).'&limit=1');
            if (($rows['data'][0]['vendor_code'] ?? '') !== $code) vmhPostbackReply(404,['error'=>'Unknown vendor.']);
        }
        $upsert = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql'
            ? 'ON DUPLICATE KEY UPDATE setting_value=?' : 'ON CONFLICT(identity_key) DO UPDATE SET setting_value=?';
        vmhReceiptQuery($db,'INSERT INTO smr_postback_settings (identity_key,setting_value) VALUES (?,?) '.$upsert,[$id,$value,$value]);
        vmhPostbackReply(200,$isClient ? ['key'=>$key] : ['enabled'=>$value !== '','host'=>parse_url($value, PHP_URL_HOST) ?: '']);
    } catch (Throwable $e) {
        vmhPostbackReply(503,['error'=>'Receipt service unavailable. Please retry.']);
    }
}
