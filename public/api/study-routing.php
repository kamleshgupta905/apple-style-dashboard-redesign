<?php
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
            'loi' => $study['loi'] ?? $study['Loi'] ?? null,
            'ir' => $study['ir'] ?? $study['Ir'] ?? null,
            'status' => strtolower(trim((string)($study['status'] ?? 'live'))),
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
    if ($url === '' && $source === 'zamplia') {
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
    return replaceUID($url, $uid, $study['id']);
}

function vmhUnavailable(): never {
    header('Cache-Control: no-store');
    header('Content-Type: text/html; charset=utf-8');
    http_response_code(410);
    echo '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>VMH GROUP | Survey</title><main style="margin:15vh auto;padding:24px;max-width:420px;font:16px/1.6 system-ui;color:#0f172a"><img src="/vmh-logo.png" width="72" alt="VMH GROUP"><h2>This survey is unavailable</h2><p>Please check your invitation or contact the team that sent you the link.</p></main>';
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
    $study = vmhRoute($pid);
    if (!$study || $study['ref'] !== $pid) vmhUnavailable();
    $url = vmhDestination($study, $uid, $_SERVER['REMOTE_ADDR'] ?? '');
    if (!$url) vmhUnavailable();
    header('Location: ' . $url, true, 303);
    exit;
}

// The SPA and the supplier feed share this gateway. Only a logged-in staff
// session can receive raw marketplace rows, even when a partner opens the API.
function vmhStaffInventory(): bool {
    $token = $_SERVER['HTTP_X_SMR_AUTH'] ?? $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!$token || !hash_equals(SMR_SESSION_TOKEN, preg_replace('/^Bearer\s+/i', '', $token))) return false;
    if (empty($_COOKIE['SMRRecords'])) return false;
    require_once __DIR__ . '/compliance.php';
    if (!complianceSession()) return false;
    $uid = (int)($_SESSION['uid'] ?? 0);
    $valid = ($_SESSION['until'] ?? 0) > time();
    session_write_close();
    if (!$valid || !$uid) return false;
    try {
        $stmt = getDbConnection()->prepare("SELECT role_id FROM users WHERE id = ? AND (is_active = 'Y' OR is_active IS NULL)");
        $stmt->execute([$uid]);
        $role = (int)$stmt->fetchColumn();
        return $role > 0 && !in_array($role, [3, 8], true);
    } catch (Throwable $e) {
        return false;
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
        $row['entry_link'] = "https://api.vmhgroupsmr.com/vendor/auth/{$vendor}/project/{$id}?uid=[RESPONDENT_ID]";
        $row['project_id'] = $id;
        $row['project_name'] = 'VMH Research Study';
        unset($row['client_id'], $row['client_name'], $row['survey_name'], $row['live_url']);
    }
    return $rows;
}
