<?php
// Partner-only GET endpoints. Never authorize inventory with a dashboard token or vendor ID.
function vmhSupplyReply(int $status, array $body): never {
    http_response_code($status);
    echo json_encode(['success' => $status === 200, 'brand' => 'VMH GROUP'] + $body, JSON_UNESCAPED_SLASHES);
    exit;
}

function vmhSupplyRows(string $query): array {
    $result = vmhSupabaseReq('GET', $query);
    if (!$result['ok'] || !is_array($result['data'])) {
        vmhSupplyReply(503, ['error' => 'Partner inventory is temporarily unavailable. Please retry.']);
    }
    return $result['data'];
}

function vmhSupplyVendor(string $key): string {
    if (!preg_match('/^[a-f0-9]{32}$/D', $key)) {
        vmhSupplyReply(401, ['error' => 'Send the 32-character Partner Access Key in the access-key header.']);
    }
    $policy = vmhSupplyRows('smr_security_policy?select=value&key=eq.vendor_api_keys&limit=1');
    $overrides = array_change_key_case((array)($policy[0]['value'] ?? []));
    foreach (vmhSupplyRows('smr_vendors?select=vendor_code,status') as $vendor) {
        $code = trim((string)($vendor['vendor_code'] ?? ''));
        if ($code === '') continue;
        $id = strtolower($code);
        // Match the existing partnerKey.ts convention. A rotated key supersedes the legacy key.
        $expected = $overrides[$id] ?? substr(hash('sha256', "vmh-supply-key::{$id}::v1"), 0, 32);
        if (!is_string($expected) || !hash_equals(strtolower($expected), $key)) continue;
        if (!in_array(strtolower(trim($vendor['status'] ?? '')), ['active', 'y', '1'], true)) {
            vmhSupplyReply(403, ['error' => 'Partner account is inactive.']);
        }
        return $code;
    }
    vmhSupplyReply(401, ['error' => 'Invalid or revoked access-key.']);
}

function vmhSupplyStudies(string $vendor, array $assignments, array $manual): array {
    $studies = [];
    foreach ($assignments as $row) {
        if (strcasecmp(trim($row['vendor_id'] ?? ''), $vendor) !== 0) continue;
        if (!in_array(strtolower(trim($row['status'] ?? '')), ['active','live'], true)) continue;
        $pid = trim((string)($row['project_id'] ?? ''));
        if ($pid === '') continue;
        $limit = max(0, (int)($row['quota_limit'] ?? 0));
        $count = max(0, (int)($row['complete_count'] ?? 0));
        if ($limit && $count >= $limit) continue;
        $bound = preg_match('~/project/(VMH-S[A-F0-9]{18})(?:[?]|$)~', $row['entry_link'] ?? '', $match);
        if (!$bound && isset($manual[$pid])) {
            $study = $manual[$pid];
            if (array_key_exists('live_url', $study) && empty($study['live_url'])) continue;
            $ref = vmhStudyId($pid);
        } else {
            $study = vmhRoute($bound ? $match[1] : $pid);
            if (!$study || !in_array($pid, [$study['id'], $study['ref']], true)) continue;
            if ($study['source'] !== 'zamplia' && empty($study['url'])) continue;
            $ref = $study['ref'];
        }
        if (!in_array(strtolower(trim($study['status'] ?? '')), ['live','active'], true)) continue;
        if (vmhHold($ref, $vendor) || vmhAssignmentBlock($ref, $vendor)) continue;
        $studies[$ref] = [
            'survey_id' => $ref, 'survey_name' => 'VMH Research Study', 'brand' => 'VMH GROUP',
            'cpi' => round((float)($row['vendor_cpi'] ?? 0), 2), 'currency' => 'USD',
            'loi' => (int)($study['loi'] ?? 0), 'ir' => (int)($study['ir'] ?? 0),
            'quota_limit' => $limit, 'completes' => $count, 'remaining_quota' => max(0, $limit - $count),
            'country' => (string)($study['country'] ?? ''), 'status' => 'Live',
            'entry_link' => 'https://api.vmhgroupsmr.com/#/prescreener?pid=' . rawurlencode($ref)
                . '&vid=' . rawurlencode($vendor) . '&uid=[RESPONDENT_ID]',
        ];
    }
    return $studies;
}

function vmhInventoryRows(string $query): array {
    $result = vmhSupabaseReq('GET', $query);
    if (!$result['ok'] || !is_array($result['data'])) throw new RuntimeException('Inventory unavailable');
    return $result['data'];
}

// Both the respondent router and the API use the same live assignments.
function vmhVendorInventory(string $vendor): array {
    global $DATA_DIR;
    $rows = vmhInventoryRows('smr_vendor_allotments?select=project_id,vendor_id,status,quota_limit,complete_count,vendor_cpi,entry_link&vendor_id=eq.' . rawurlencode($vendor));
    $assigned = [];
    try {
        $conn = getDbConnection();
        if ($conn) {
            $stmt = $conn->prepare('SELECT * FROM vendor_allotments WHERE vendor_id = ?');
            $stmt->execute([$vendor]);
            $assigned = $stmt->fetchAll(PDO::FETCH_ASSOC);
        }
    } catch (Throwable $e) {}
    if (!$assigned) $assigned = json_decode((string)@file_get_contents($DATA_DIR . '/vendor_allotments.json'), true) ?: [];
    $byProject = [];
    foreach (array_merge($assigned, $rows) as $item) {
        if (strcasecmp(trim($item['vendor_id'] ?? ''), $vendor) !== 0) continue;
        $pid = (string)$item['project_id'];
        $existing = $byProject[$pid] ?? null;
        if ($existing) {
            // A stale mirror must not reopen a paused or full assignment, or
            // discard the provider-specific reference saved by the gateway.
            if (vmhBlockedStatus((string)($existing['status'] ?? ''))) $item['status'] = $existing['status'] ?? 'Paused';
            $item['complete_count'] = max((int)($item['complete_count'] ?? 0), (int)($existing['complete_count'] ?? 0));
            if (!empty($existing['quota_limit']) && $item['complete_count'] >= (int)$existing['quota_limit']) $item['status'] = 'Closed';
            if (str_contains($existing['entry_link'] ?? '', '/project/VMH-S') && !str_contains($item['entry_link'] ?? '', '/project/VMH-S')) {
                $item['entry_link'] = $existing['entry_link'];
            }
        }
        $byProject[$pid] = $item;
    }
    $manual = [];
    if ($byProject) {
        $manual = array_column(vmhInventoryRows('smr_projects?select=project_id,status,loi,ir,live_url'), null, 'project_id');
    }
    return vmhSupplyStudies($vendor, $byProject, $manual);
}

function vmhPickNext(array $studies, array $attempted): ?string {
    $seen = array_fill_keys(array_map('strval', $attempted), true);
    $best = null;
    foreach ($studies as $ref => $study) {
        if (isset($seen[$ref]) || $study['status'] !== 'Live') continue;
        if ($study['quota_limit'] && !$study['remaining_quota']) continue;
        if ($best === null || $study['cpi'] > $studies[$best]['cpi']) $best = $ref;
    }
    return $best;
}

function vmhNextAssignment(string $vendor, string $uid, array $attempted = []): ?string {
    if ($vendor === '' || vmhIsPlaceholderUid($uid)) return null;
    $partners = vmhInventoryRows('smr_vendors?select=vendor_code,status&vendor_code=eq.' . rawurlencode($vendor) . '&limit=1');
    $partner = $partners[0] ?? [];
    if (($partner['vendor_code'] ?? '') !== $vendor ||
        !in_array(strtolower(trim($partner['status'] ?? '')), ['active','y','1'], true)) return null;
    $studies = vmhVendorInventory($vendor);
    if (!$studies) return null;
    $history = vmhInventoryRows('smr_leads?select=project_id,status&vendor_code=eq.' . rawurlencode($vendor)
        . '&uid=eq.' . rawurlencode($uid) . '&limit=1000');
    if (count($history) >= 1000) return null;
    foreach ($history as $lead) {
        $id = (string)($lead['project_id'] ?? '');
        if ($id !== '') $attempted[] = $id;
    }
    $seen = [];
    foreach (array_unique($attempted) as $id) {
        $seen[] = $id;
        if (!str_starts_with($id, 'VMH')) {
            $seen[] = vmhPublicStudy($id);
            $seen[] = vmhStudyId($id);
        }
    }
    return vmhPickNext($studies, $seen);
}

if (($normalizedRoute ?? '') === 'survey/next' && $method === 'POST') {
    header('Cache-Control: private, no-store');
    $prior = array_values(array_filter(array_slice((array)($body['attempted'] ?? []), 0, 500), 'is_string'));
    try {
        $next = vmhNextAssignment(trim((string)($body['vendor'] ?? '')), trim((string)($body['uid'] ?? '')), $prior);
        vmhSupplyReply(200, ['next' => $next]);
    } catch (Throwable $e) {
        vmhSupplyReply(503, ['error' => 'Could not check for surveys. Please retry.']);
    }
}

if (($normalizedRoute ?? '') === 'partner/credential') {
    header('Cache-Control: private, no-store');
    if ($method !== 'POST' || !vmhStaffInventory(8)) {
        vmhSupplyReply(403, ['error' => 'Sign in again with vendor integration permission.']);
    }
    $code = trim((string)($body['code'] ?? ''));
    $action = $body['action'] ?? '';
    if (!$code || !in_array($action, ['copy', 'rotate', 'provision', 'check'], true)) vmhSupplyReply(400, ['error' => 'Invalid request.']);
    $found = vmhSupplyRows('smr_vendors?select=vendor_code&vendor_code=eq.' . rawurlencode($code) . '&limit=1');
    if (($found[0]['vendor_code'] ?? null) !== $code) vmhSupplyReply(404, ['error' => 'Partner not found.']);
    $lock = @fopen(vmhRouteCache() . '.credentials.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) vmhSupplyReply(503, ['error' => 'Please retry.']);
    $policy = vmhSupplyRows('smr_security_policy?select=value&key=eq.vendor_api_keys&limit=1');
    $map = $policy[0]['value'] ?? [];
    if (!is_array($map)) vmhSupplyReply(503, ['error' => 'Key storage unavailable.']);
    $id = strtolower($code);
    $current = array_change_key_case($map)[$id] ?? null;
    if ($action === 'copy') {
        $key = $current ?? substr(hash('sha256', "vmh-supply-key::{$id}::v1"), 0, 32);
        vmhSupplyReply(200, ['accessKey' => $key]);
    }
    if ($action === 'rotate' || ($action === 'provision' && !$current)) {
        foreach ($map as $k => $_) if (strtolower((string)$k) === $id) unset($map[$k]);
        $map[$code] = bin2hex(random_bytes(16));
        $saved = vmhSupabaseReq('POST', 'smr_security_policy?on_conflict=key', [
            'key' => 'vendor_api_keys', 'name' => 'vendor_api_keys', 'value' => (object)$map, 'updated_at' => gmdate('c')
        ], ['Prefer: resolution=merge-duplicates,return=minimal']);
        if (!$saved['ok']) vmhSupplyReply(503, ['error' => 'Could not save the key.']);
    }
    if ($action === 'provision' || $action === 'check') {
        $stored = array_change_key_case($map)[$id] ?? substr(hash('sha256', "vmh-supply-key::{$id}::v1"), 0, 32);
        if (!is_string($stored) || vmhSupplyVendor(strtolower($stored)) !== $code) {
            vmhSupplyReply(503, ['error' => 'Could not confirm partner access.']);
        }
        flock($lock, LOCK_UN);
        fclose($lock);
        try {
            $count = count(vmhVendorInventory($code));
        } catch (Throwable $e) {
            vmhSupplyReply(503, ['error' => 'Partner saved. Could not load inventory.']);
        }
        vmhSupplyReply(200, ['connected' => true, 'total' => $count]);
    }
    vmhSupplyReply(200, []);
}
if (!str_starts_with($normalizedRoute ?? '', 'supply/')) return;
header('Cache-Control: private, no-store');
if ($method !== 'GET') {
    header('Allow: GET, OPTIONS');
    vmhSupplyReply(405, ['error' => 'Use GET.']);
}
if ($normalizedRoute === 'supply/openapi.json') {
    readfile(__DIR__ . '/supply/openapi.json');
    exit;
}
if ($normalizedRoute === 'supply/identify') {
    $vendor = vmhSupplyVendor(strtolower(trim($_SERVER['HTTP_ACCESS_KEY'] ?? '')));
    vmhSupplyReply(200, ['vendor' => ['vendor_code' => $vendor, 'vendor_name' => $vendor]]);
}
if (!preg_match('~^supply/projects(?:/([^/]+))?$~D', $normalizedRoute, $parts)) {
    vmhSupplyReply(404, ['error' => 'Unknown supply endpoint.']);
}
$key = $_SERVER['HTTP_ACCESS_KEY'] ?? $_SERVER['HTTP_X_ACCESS_KEY'] ?? $_SERVER['HTTP_X_API_KEY'] ?? '';
$vendor = vmhSupplyVendor(strtolower(trim($key)));
try {
    $studies = vmhVendorInventory($vendor);
} catch (Throwable $e) {
    vmhSupplyReply(503, ['error' => 'Partner inventory is temporarily unavailable. Please retry.']);
}
if (isset($parts[1])) {
    if (!isset($studies[$parts[1]])) vmhSupplyReply(404, ['error' => 'No live assignment for this survey.']);
    vmhSupplyReply(200, ['survey' => $studies[$parts[1]]]);
}
vmhSupplyReply(200, [
    'total' => count($studies), 'generated_at' => gmdate('c'),
    'universal_router_url' => 'https://api.vmhgroupsmr.com/#/router?vid=' . rawurlencode($vendor) . '&uid=[RESPONDENT_ID]',
    'surveys' => array_values($studies),
]);
