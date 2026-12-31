<?php
declare(strict_types=1);

// Fixed server-to-server reads only. No URLs, results or respondent IDs from HTTP callers.
function vmhZamRead(string $path, array $params): array {
    global $ZAMPLIA_BASE_URL, $ZAMPLIA_API_KEY;
    if (rtrim($ZAMPLIA_BASE_URL, '/') !== 'https://surveysupply.zamplia.com/api/v1'
        || !in_array($path, ['/Reconciliation/GetReconciliation','/Surveys/getUsersSessionEvents'], true)) {
        throw new RuntimeException('Invalid reconciliation source');
    }
    $ch = curl_init(rtrim($ZAMPLIA_BASE_URL,'/').$path.'?'.http_build_query($params));
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER=>true, CURLOPT_FOLLOWLOCATION=>false, CURLOPT_PROTOCOLS=>CURLPROTO_HTTPS,
        CURLOPT_SSL_VERIFYPEER=>true, CURLOPT_SSL_VERIFYHOST=>2, CURLOPT_IPRESOLVE=>CURL_IPRESOLVE_V4,
        CURLOPT_CONNECTTIMEOUT=>4, CURLOPT_TIMEOUT=>10,
        CURLOPT_HTTPHEADER=>['Accept: application/json','ZAMP-KEY: '.$ZAMPLIA_API_KEY],
    ]);
    $raw = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($status !== 200 || !is_string($raw)) throw new RuntimeException('Zamplia unavailable');
    $response = json_decode($raw, false, 64, JSON_THROW_ON_ERROR | JSON_BIGINT_AS_STRING);
    if (($response->success ?? null) !== true || ($response->result->success ?? null) !== true) {
        throw new RuntimeException('Unconfirmed Zamplia result');
    }
    return (array)$response->result;
}

function vmhZamMonths(int $now): array {
    $start = gmdate('Y-m', $now);
    return [$start,gmdate('Y-m',strtotime($start.'-01 00:00:00 UTC') - 1)];
}

// TotalCount can count groups, including two empty lists. Read the actual UID arrays.
// Prefix map keys so PHP never coerces digit strings or discards leading zeroes.
function vmhZamReport(array $result): array {
    if (!is_array($result['data'] ?? null) || !array_is_list($result['data'])) throw new RuntimeException('Invalid report');
    $groups = [];
    foreach ($result['data'] as $item) {
        $row = (array)$item;
        $type = $row['Type'] ?? '';
        if (!in_array($type, ['PositiveReconcile','NegativeReconcile'],true)
            || !is_array($row['UIDs'] ?? null) || !array_is_list($row['UIDs'])) throw new RuntimeException('Invalid group');
        $groups[$type] ??= [];
        foreach ($row['UIDs'] as $value) {
            if (!is_int($value) && !is_string($value)) throw new RuntimeException('Invalid UID type');
            $uid = (string)$value;
            if (trim($uid) !== $uid || $uid === '' || strlen($uid)>255 || preg_match('/[\x00-\x1F]/',$uid))
                throw new RuntimeException('Invalid UID');
            $groups[$type]['u:'.$uid] = $uid;
        }
    }
    if (!$groups && ($result['TotalCount'] ?? null) !== 0) throw new RuntimeException('Missing reconciliation groups');
    return [$groups['PositiveReconcile'] ?? [], $groups['NegativeReconcile'] ?? []];
}

function vmhZamInit(PDO $db): void {
    $db->exec("CREATE TABLE IF NOT EXISTS smr_zamplia_reviews (
        item_key CHAR(64) PRIMARY KEY, report_month CHAR(7) NOT NULL, respondent VARCHAR(255) NOT NULL,
        first_seen BIGINT NOT NULL, checked BIGINT NOT NULL, decision VARCHAR(32) NOT NULL, txn CHAR(32)
    )");
}

function vmhZamSummary(PDO $db): array {
    return json_decode(vmhPostbackSetting($db,'zamplia:sync') ?? '{}',true) ?: [];
}

function vmhZamSave(PDO $db, array $summary): void {
    $value = json_encode($summary,JSON_THROW_ON_ERROR);
    $update = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql'
        ? 'ON DUPLICATE KEY UPDATE setting_value=?' : 'ON CONFLICT(identity_key) DO UPDATE SET setting_value=?';
    vmhReceiptQuery($db,'INSERT INTO smr_postback_settings (identity_key,setting_value) VALUES (?,?) '.$update,
        ['zamplia:sync',$value,$value]);
}

function vmhZamCandidates(PDO $db, string $uid): array {
    // Only provider-bound VMH references qualify. A local project with the same survey number cannot match.
    $rows = vmhReceiptQuery($db, 'SELECT * FROM smr_survey_receipts WHERE respondent=?',[$uid]);
    $matches = [];
    while ($r = $rows->fetch(PDO::FETCH_ASSOC)) {
        if ($r['respondent'] !== $uid || $r['study_ref'] !== vmhStudyId($r['original_id'],'zamplia')) continue;
        $matches[] = $r;
        if (count($matches)>1) break;
    }
    return $matches;
}

function vmhZamDecision(PDO $db, array $item, callable $read, int &$budget): array {
    $uid = $item['respondent'];
    if (vmhIsPlaceholderUid($uid) || vmhTestOutcome($uid,[])) return ['excluded',null];
    $rows = vmhZamCandidates($db,$uid);
    if (!$rows) return ['unmatched',null];
    if (count($rows)!==1) return ['ambiguous',null];
    $r = $rows[0];
    // This feed uses the production ZAMP_GLOBAL account only. Never infer a
    // different buyer from a reused survey number or a vendor-supplied UID.
    if ((int)$r['outcome'] !== 1 || strtoupper($r['buyer']) !== 'ZAMP_GLOBAL' || !$r['partner'] || $r['partner']==='Direct'
        || (int)$r['recorded_at'] > (int)$item['first_seen'] || !ctype_digit($r['original_id'])
        || $r['attempt'] !== vmhReceiptKey($r['partner'],$r['study_ref'],$uid)) return ['unverified',null];
    if ($r['rejected_at'] !== null) return ['already_rejected',$r['txn']];
    if ($r['vendor_rate'] === null) return ['missing_rate',null];
    if ($budget <= 0) return ['queued',null];
    $budget--;
    try {
        $result = $read('/Surveys/getUsersSessionEvents',['SurveyId'=>$r['original_id'],'TransactionId'=>$uid]);
    } catch (Throwable $e) { return ['session_unavailable',null]; }
    $session = (array)($result['data'] ?? []);
    foreach (['SurveyId'=>$r['original_id'],'TransactionId'=>$uid] as $key=>$expected) {
        $v = $session[$key] ?? null;
        if ((!is_int($v) && !is_string($v)) || (string)$v !== $expected) return ['id_mismatch',null];
    }
    // NegativeReconcile is the decision. The session independently corroborates the survey and transaction.
    if (!in_array((string)($session['StatusCode'] ?? ''),['300','410'],true)) return ['session_review',null];
    return ['verified',$r['txn']];
}

function vmhZamApply(PDO $db, array $item, string $decision, ?string $txn, int $now): void {
    $db->beginTransaction();
    try {
        if ($decision === 'verified') {
            $matches = vmhZamCandidates($db,$item['respondent']);
            if (count($matches)!==1 || $matches[0]['txn'] !== $txn) {
                $decision = 'ambiguous';
                $txn = null;
            } else {
                $decision = vmhReverseComplete($db,$txn) ? 'rejected' : 'already_rejected';
            }
        }
        vmhReceiptQuery($db,'UPDATE smr_zamplia_reviews SET checked=?, decision=?, txn=? WHERE item_key=?',
            [$now,$decision,$txn,$item['item_key']]);
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        throw $e;
    }
    if ($decision === 'rejected') vmhNotifyChange();
}

// Pull both months before making any decisions. Never apply an old partial feed after an outage.
function vmhZamSync(PDO $db, int $now, ?callable $read = null): array {
    $read ??= 'vmhZamRead';
    $state = vmhZamSummary($db);
    if (($state['next'] ?? 0) > $now) return $state;
    $state['attempt'] = $now;
    $state['next'] = $now+300;
    $state['ok'] = false;
    $periods = vmhZamMonths($now);
    try {
        $negative = $positive = $counts = [];
        foreach ($periods as $month) {
            [$yes,$no] = vmhZamReport($read('/Reconciliation/GetReconciliation',
                ['Month'=>substr($month,5),'Year'=>substr($month,0,4)]));
            $counts[$month] = ['positive'=>count($yes),'negative'=>count($no)];
            $positive += $yes;
            foreach ($no as $k=>$uid) $negative[$k][$month] = $uid;
        }
        $todo = [];
        foreach ($negative as $k=>$months) {
            foreach ($months as $month=>$uid) {
                $id = hash('sha256',$month."\0".$uid);
                $item = vmhReceiptQuery($db,'SELECT * FROM smr_zamplia_reviews WHERE item_key=?',[$id])->fetch(PDO::FETCH_ASSOC);
                if (!$item) {
                    vmhReceiptQuery($db,'INSERT INTO smr_zamplia_reviews (item_key,report_month,respondent,first_seen,checked,decision)
                        VALUES (?,?,?,?,0,?)',[$id,$month,$uid,$now,'queued']);
                    $item = ['item_key'=>$id,'respondent'=>$uid,'first_seen'=>$now,'checked'=>0,'decision'=>'queued'];
                }
                if (in_array($item['decision'],['rejected','already_rejected'],true)) continue;
                if (isset($positive[$k]) || count($months)>1 || $item['decision']==='conflict') {
                    vmhZamApply($db,$item,'conflict',null,$now);
                } else $todo[] = $item;
            }
        }
        usort($todo,fn($a,$b)=>(int)$a['checked'] <=> (int)$b['checked']);
        $budget = 10;
        $backlog = false;
        foreach ($todo as $item) {
            [$decision,$txn] = vmhZamDecision($db,$item,$read,$budget);
            if ($decision === 'queued') { $backlog = true; continue; }
            vmhZamApply($db,$item,$decision,$txn,$now);
        }
        $state = ['ok'=>true,'attempt'=>$now,'checked'=>$now,'months'=>$counts,'next'=>$now+($backlog ? 300 : 900)];
    } catch (Throwable $e) {
        error_log('Zamplia reconciliation check incomplete. Retrying automatically.');
    }
    vmhZamSave($db,$state);
    return $state;
}

function vmhZamWorker(): void {
    $lock = fopen(sys_get_temp_dir().'/vmh-zamplia-reconcile-'.substr(hash('sha256',__DIR__),0,16).'.lock','c');
    if (!$lock || !flock($lock,LOCK_EX|LOCK_NB)) return;
    try {
        $db = vmhPostbackDb();
        vmhZamInit($db);
        vmhZamSync($db,time());
        vmhFlushReceipts();
    } catch (Throwable $e) {
        error_log('Zamplia reconciliation worker unavailable.');
    } finally { fclose($lock); }
}

function vmhZamStatus(PDO $db, bool $staff): array {
    $state = vmhZamSummary($db);
    $public = ['ok'=>!empty($state['ok']),'checked'=>$state['checked'] ?? null,'attempt'=>$state['attempt'] ?? null,
        'delayed'=>empty($state['checked']) || time() - $state['checked'] > 1200];
    if (!$staff) return $public;
    $pending = $rejected = 0;
    $items = [];
    if (!empty($state['attempt'])) {
        $totals = $db->query('SELECT decision,COUNT(*) AS n FROM smr_zamplia_reviews GROUP BY decision');
        foreach ($totals->fetchAll(PDO::FETCH_ASSOC) as $row) {
            if (in_array($row['decision'],['rejected','already_rejected'],true)) $rejected += (int)$row['n'];
            else $pending += (int)$row['n'];
        }
        if ($pending) $items = $db->query("SELECT report_month,respondent,decision FROM smr_zamplia_reviews
            WHERE decision NOT IN ('rejected','already_rejected') ORDER BY first_seen DESC,item_key LIMIT 100")->fetchAll(PDO::FETCH_ASSOC);
    }
    return $public+['months'=>$state['months'] ?? [],'pending'=>$pending,'rejected'=>$rejected,'items'=>$items];
}
