<?php
require_once __DIR__ . '/availability.php';
// The public reference binds an upstream survey number to its source. It is
// a label, not an access token. Existing VMH project numbers stay unchanged.
function vmhStudyId(string $id, string $source = 'legacy'): string {
    if (in_array($source, ['legacy', 'project'], true) && preg_match('/^VMH[A-Z0-9_-]+$/iD', $id)) return $id;
    return ($source === 'legacy' ? 'VMH-P' : 'VMH-S') . strtoupper(substr(hash('sha256', $source . "\0" . $id), 0, 18));
}

function vmhRouteCache(): string {
    return sys_get_temp_dir() . '/vmh-studies-' . substr(hash('sha256', __DIR__), 0, 16) . '.json';
}

function vmhRouteIndex(array $studies): array {
    $byId = $legacy = [];
    foreach ($studies as $study) {
        $id = (string)($study['survey_id'] ?? $study['SurveyId'] ?? $study['id'] ?? '');
        if ($id === '' || empty($study['vmh_id'])) continue;
        $ref = $study['vmh_id'];
        $byId[$ref] = [
            'id' => $id, 'ref' => $ref, 'source' => $study['_route_source'],
            'name' => $study['survey_name'] ?? $study['Name'] ?? $study['name'] ?? '',
            'client' => $study['client_name'] ?? $study['client'] ?? '',
            'client_id' => $study['client_id'] ?? null,
            'country' => $study['country'] ?? '',
            'cpi' => $study['cpi'] ?? $study['Cpi'] ?? $study['CPI'] ?? $study['cost_per_complete'] ?? null,
            'loi' => $study['loi'] ?? $study['Loi'] ?? null,
            'ir' => $study['ir'] ?? $study['Ir'] ?? null,
            'status' => strtolower(trim((string)($study['status'] ?? $study['Status'] ?? 'live'))),
            'url' => trim((string)($study['live_url'] ?? $study['SurveyUrl'] ?? $study['LiveLink'] ?? '')),
        ];
        // A legacy number that belongs to more than one provider must stop.
        $legacy[$id] = array_key_exists($id, $legacy) && $legacy[$id] !== $ref ? '' : $ref;
    }
    return ['byId' => $byId, 'legacy' => $legacy];
}

function vmhRoutes(): array {
    static $routes;
    if (isset($routes)) return $routes;
    $file = vmhRouteCache();
    if (is_file($file) && time() - filemtime($file) < 90) {
        $cache = json_decode((string)@file_get_contents($file), true);
        if (isset($cache['byId'], $cache['legacy'])) return $routes = $cache;
    }
    return $routes = vmhRouteIndex(fetchAllMarketplaceSurveys(false)['merged']);
}

function vmhRoute(string $pid): ?array {
    if ($pid === '') return null;
    $index = vmhRoutes();
    $ref = $index['legacy'][$pid] ?? $pid;
    return $index['byId'][$ref] ?? null;
}

function vmhPublicStudy(string $pid): string {
    if ($pid === '' || str_starts_with(strtoupper($pid), 'VMH')) return $pid;
    // Never reinterpret an unallocated exchange number as a manual study.
    return vmhRoute($pid)['ref'] ?? vmhStudyId($pid, ctype_digit($pid) ? 'unavailable' : 'legacy');
}

function vmhDestination(array $study, string $uid, string $ip): ?string {
    if (!in_array($study['status'], ['live', 'active'], true)) return null;
    $url = $study['url'];
    $source = $study['source'];
    $generated = $url === '' && $source === 'zamplia';
    if ($generated) {
        $gen = zampliaRequest('/Surveys/GenerateLink', [
            'SurveyId' => $study['id'], 'IpAddress' => $ip, 'TransactionId' => $uid
        ]);
        if (!empty($gen['success'])) $url = $gen['data'][0]['LiveLink'] ?? '';
    }
    if (!$url || preg_match('/[\x00-\x20\\\\]/', $url)) return null;
    $parts = parse_url($url);
    $host = strtolower($parts['host'] ?? '');
    if (($parts['scheme'] ?? '') !== 'https' || !$host || isset($parts['user']) || isset($parts['pass'])) return null;
    $isZamplia = $host === 'zamplia.com' || str_ends_with($host, '.zamplia.com');
    if ($source !== 'zamplia' && $source !== 'project' && $isZamplia) return null;
    if ($source === 'partner:ss' || str_contains($source, 'sherpa')) {
        if (!str_ends_with($host, '.surveysherpa.com')) return null;
        parse_str($parts['query'] ?? '', $query);
        if (isset($query['sid']) && (string)$query['sid'] !== $study['id']) return null;
    }
    // GenerateLink may already contain the URL-encoded TransactionId. Keep it
    // intact rather than adding a second uid parameter to a signed link.
    if ($generated && $isZamplia) {
        parse_str($parts['query'] ?? '', $fields);
        if (isset($fields['uid']) && $fields['uid'] === $uid) return $url;
    }
    return replaceUID($url, $uid, $study['id']);
}

function vmhUnavailable(): never {
    header('Cache-Control: no-store');
    header('Content-Type: text/html; charset=utf-8');
    http_response_code(410);
    echo '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>VMH GROUP | Survey</title><main style="margin:15vh auto;padding:24px;max-width:420px;font:16px/1.6 system-ui;color:#0f172a"><img src="/vmh-logo.png" width="72" alt="VMH GROUP"><h2>This survey is unavailable</h2><p>Please check your invitation or contact the team that sent you the link.</p></main>';
    exit;
}

// Keep staff labels after inventory closes. This index never contains launch URLs
// and must never be consulted by the respondent router.
function vmhStudyHistory(): string {
    return vmhRouteCache() . '.labels';
}

function vmhRememberStudies(array $studies): void {
    if (!$studies) return;
    $handle = @fopen(vmhStudyHistory(), 'c+');
    if (!$handle) return;
    if (flock($handle, LOCK_EX)) {
        $history = json_decode(stream_get_contents($handle), true) ?: [];
        $now = time();
        foreach ($studies as $ref => $row) {
            if (empty($row['cpi']) && !empty($history[$ref]['cpi'])) $row['cpi'] = $history[$ref]['cpi'];
            $history[$ref] = ['seen' => $now] + array_intersect_key($row, array_flip(['id','name','client','client_id','cpi','source']));
        }
        $history = array_filter($history, fn($row) => $row['seen'] > $now - 90 * 86400);
        $encoded = json_encode($history);
        if ($encoded !== false) {
            rewind($handle);
            ftruncate($handle, 0);
            fwrite($handle, $encoded);
            fflush($handle);
        }
        flock($handle, LOCK_UN);
    }
    fclose($handle);
}

if ($normalizedRoute === 'survey/staff-studies' && $method === 'POST') {
    header('Cache-Control: private, no-store');
    $details = $activeStudies = [];
    if (vmhStaffInventory() && is_array($body['ids'] ?? null)) {
        foreach (array_slice($body['ids'], 0, 500) as $id) {
            if (!is_string($id) || strlen($id) > 128) continue;
            $row = vmhRoute($id);
            if ($row) $activeStudies[$row['ref']] = $row;
            if (!$row && preg_match('/^VMH-[SP][A-F0-9]{18}$/D', $id)) {
                $history ??= json_decode((string)@file_get_contents(vmhStudyHistory()), true) ?: [];
                $row = $history[$id] ?? null;
            }
            if (!$row && !str_starts_with($id, 'VMH-S')) {
                $history ??= json_decode((string)@file_get_contents(vmhStudyHistory()), true) ?: [];
                if (!isset($byOriginal)) {
                    $byOriginal = [];
                    foreach ($history as $ref => $saved) {
                        $raw = $saved['id'];
                        $byOriginal[$raw] = array_key_exists($raw, $byOriginal) ? null : $saved + ['ref' => $ref];
                    }
                }
                $row = $byOriginal[$id] ?? null;
            }
            if (!$row && preg_match('/^VMH-S[A-F0-9]{18}$/D', $id)) {
                // Older gateway entries already saved the exact public/original pair.
                $receipts ??= array_column(json_decode((string)@file_get_contents($DATA_DIR . '/leads.json'), true) ?: [], 'project_id', 'vmh_id');
                if (!empty($receipts[$id])) $row = ['id' => $receipts[$id], 'name' => '', 'client' => ''];
            }
            if (!$row) continue;
            $details[$id] = array_filter([
                'project_id' => $row['id'], 'project_name' => $row['name'], 'client_name' => $row['client'],
                'client_id' => $row['client_id'] ?? null, 'vmh_id' => $row['ref'] ?? $id,
                'study_cpi' => $row['cpi'] ?? null,
            ], fn($v) => $v !== '' && $v !== null);
        }
    }
    vmhRememberStudies($activeStudies);
    echo json_encode(['data' => (object)$details]);
    exit;
}

if ($normalizedRoute === 'survey/labels' && $method === 'POST') {
    $ids = $body['ids'] ?? [];
    $refs = $meta = [];
    if (is_array($ids)) {
        foreach (array_slice($ids, 0, 500) as $id) {
            if (!is_string($id) || strlen($id) > 128) continue;
            $ref = $refs[$id] = vmhPublicStudy($id);
            if (str_starts_with($ref, 'VMH-S') && ($row = vmhRoute($ref))) {
                $meta[$ref] = ['loi' => $row['loi'] ?? null, 'ir' => $row['ir'] ?? null];
            }
        }
    }
    header('Cache-Control: no-store');
    echo json_encode(['data' => (object)$refs, 'meta' => (object)$meta]);
    exit;
}

if ($normalizedRoute === 'survey/launch') {
    if ($method !== 'POST' || ($body['accepted'] ?? '') !== '1' || ($body['adult'] ?? '') !== '1') vmhUnavailable();
    $pid = (string)($body['pid'] ?? '');
    $uid = (string)($body['uid'] ?? '');
    header('Referrer-Policy: no-referrer');
    header('Cache-Control: no-store');
    if ($uid === '' || !preg_match('/^VMH-S[A-F0-9]{18}$/D', $pid)) vmhUnavailable();
    if (vmhStudyBlock($pid, (string)($body['vendor'] ?? ''))) vmhUnavailable();
    $study = vmhRoute($pid);
    if (!$study || $study['ref'] !== $pid) vmhUnavailable();
    $url = vmhDestination($study, $uid, $_SERVER['REMOTE_ADDR'] ?? '');
    if (!$url) vmhUnavailable();
    vmhRememberStudies([$pid => $study]);
    header('Location: ' . $url, true, 303);
    exit;
}

// Verify the existing secondary staff login at the gateway too. Its inventory
// session is separate from the MySQL-only document permissions.
function vmhStaffRole(array $row): bool {
    $role = (int)($row['role_id'] ?? 0);
    $name = strtolower(trim((string)($row['role_name'] ?? '')));
    if (!$role || in_array($role, [3, 8], true) || in_array($name, ['vendor', 'supplier'], true)) return false;
    if (isset($row['is_active']) && !in_array(strtolower((string)$row['is_active']), ['1', 'true', 'y', 'active'], true)) return false;
    if (isset($row['status']) && !in_array(strtolower((string)$row['status']), ['1', 'true', 'y', 'active'], true)) return false;
    return true;
}

function vmhSecondaryStaff(string $username, string $password): ?array {
    if ($username === '' || $password === '' || !function_exists('curl_init')) return null;
    $params = [
        'select' => 'id,username,name,email,role_id,role_name,is_active,status,menu_permissions,granular_permissions,password',
        'username' => 'ilike.' . str_replace(['\\', '%', '_', '*'], ['\\\\', '\\%', '\\_', '\\*'], $username),
        'limit' => '2',
    ];
    $ch = curl_init(VMH_DATA_API . 'smr_users?' . http_build_query($params, '', '&', PHP_QUERY_RFC3986));
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 5, CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4, CURLOPT_HTTPHEADER => [
            'apikey: ' . VMH_DATA_KEY, 'Authorization: Bearer ' . VMH_DATA_KEY, 'Accept: application/json'
        ]
    ]);
    $response = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($status !== 200 || !$response) return null;
    $rows = json_decode($response, true);
    if (!is_array($rows) || count($rows) !== 1 || !isset($rows[0]['password'])) return null;
    $user = $rows[0];
    if (strcasecmp((string)$user['username'], $username) !== 0 || !vmhStaffRole($user)) return null;
    $stored = (string)$user['password'];
    unset($user['password']);
    $valid = password_get_info($stored)['algo'] ? password_verify($password, $stored) : hash_equals($stored, $password);
    if (!$valid) return null;
    $user['permissions'] = $user['menu_permissions'] ?? [];
    return $user;
}

// The SPA and the supplier feed share this gateway. Only a logged-in staff
// session can receive raw marketplace rows, even when a partner opens the API.
function vmhStaffInventory(int $manage = 0, ?array &$session = null, bool $renew = false): bool {
    $token = $_SERVER['HTTP_X_SMR_AUTH'] ?? $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!$token || !hash_equals(SMR_SESSION_TOKEN, preg_replace('/^Bearer\s+/i', '', $token))) return false;
    if (empty($_COOKIE['SMRRecords'])) return false;
    require_once __DIR__ . '/compliance.php';
    $unavailable = false;
    if (!complianceSession(false, $unavailable)) {
        if ($unavailable) $session = ['unavailable' => true];
        return false;
    }
    $uid = (int)($_SESSION['uid'] ?? 0);
    $secondary = (int)($_SESSION['inventory_staff'] ?? 0);
    $session = ['userId' => $secondary ?: $uid, 'username' => $_SESSION['account'] ?? null, 'until' => (int)($_SESSION['until'] ?? 0)];
    try {
        if ($session['until'] <= time() || (!$uid && !$secondary)) return false;
        $refresh = (int)($_SESSION['checked'] ?? 0) <= time() - SMR_SESSION_CHECK;
        if ($secondary && ($refresh || $manage)) {
            // Check the same account that signed in, without retrieving its password.
            $res = vmhSupabaseReq('GET', 'smr_users?select=id,username,role_id,role_name,is_active,status,menu_permissions,granular_permissions&id=eq.' . $secondary . '&limit=1');
            if (!$res['ok'] || !is_array($res['data'])) {
                $session['unavailable'] = true;
                return false;
            }
            $staff = $res['data'][0] ?? null;
            if (!$staff || (int)$staff['id'] !== $secondary || !vmhStaffRole($staff)
                || ($session['username'] && strcasecmp($session['username'], $staff['username']) !== 0)) {
                $_SESSION = [];
                return false;
            }
            smrSetSessionPermissions($staff);
            $_SESSION['checked'] = time();
        } elseif (!$secondary) {
            $db = getDbConnection();
            $stmt = $db->prepare("SELECT u.username, u.role_id, r.role AS role_name FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND (u.is_active = 'Y' OR u.is_active IS NULL)");
            $stmt->execute([$uid]);
            $staff = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$staff || !vmhStaffRole($staff)
                || ($session['username'] && strcasecmp($session['username'], $staff['username']) !== 0)) {
                $_SESSION = [];
                return false;
            }
            if ($manage) {
                $permissions = $db->prepare('SELECT menu_id, edit FROM menu_permissions WHERE user_id = ?');
                $permissions->execute([$uid]);
                $rows = $permissions->fetchAll(PDO::FETCH_ASSOC);
                $staff['menu_permissions'] = array_column($rows, 'menu_id');
                $staff['granular_permissions'] = array_column($rows, null, 'menu_id');
                smrSetSessionPermissions($staff);
            }
        }
        if ($manage && empty($_SESSION['manage'][$manage])) return false;
        if ($renew) {
            if (!smrRenewSession()) {
                $session['unavailable'] = true;
                return false;
            }
            $session['until'] = $_SESSION['until'];
        }
        return true;
    } catch (Throwable $e) {
        $session['unavailable'] = true;
        return false;
    } finally {
        session_write_close();
    }
}

function vmhSupplierRow(array $row): array {
    $id = $row['vmh_id'];
    return [
        'survey_id' => $id, 'project_id' => $id, 'id' => $id, 'vmh_id' => $id,
        'survey_name' => 'VMH Research Study', 'client_name' => 'VMH GROUP',
        'status' => $row['status'] ?? 'Live', 'country' => $row['country'] ?? '',
        'loi' => $row['loi'] ?? $row['Loi'] ?? 0, 'ir' => $row['ir'] ?? $row['Ir'] ?? 0,
    ];
}

function vmhAllotments(array $rows): array {
    header('Cache-Control: private, no-store');
    if (vmhStaffInventory()) return $rows;
    foreach ($rows as &$row) {
        $link = (string)($row['entry_link'] ?? '');
        $id = preg_match('~/project/(VMH-S[A-F0-9]{18})(?:\?|$)~', $link, $match)
            ? $match[1] : vmhPublicStudy((string)($row['project_id'] ?? ''));
        $vendor = rawurlencode((string)($row['vendor_id'] ?? ''));
        $block = vmhBlockedStatus((string)($row['status'] ?? '')) ?? vmhStudyBlock($id, (string)($row['vendor_id'] ?? ''));
        $row['status'] = $block ?? 'Live';
        $row['entry_link'] = $block ? null : "https://api.vmhgroupsmr.com/vendor/auth/{$vendor}/project/{$id}?uid=[RESPONDENT_ID]";
        $row['project_id'] = $id;
        $row['project_name'] = 'VMH Research Study';
        unset($row['client_id'], $row['client_name'], $row['survey_name'], $row['live_url']);
    }
    return $rows;
}
