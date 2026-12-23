<?php
// A global hold and a vendor hold are independent. Resuming one cannot clear the other.
function vmhHoldFile(): string {
    global $DATA_DIR;
    return $DATA_DIR . '/study-holds.json';
}

function vmhHoldKey(string $ref, string $vendor = ''): string {
    return hash('sha256', $ref . "\0" . strtolower(trim($vendor)));
}

function vmhHolds(): array {
    static $holds;
    if (isset($holds)) return $holds;
    $file = vmhHoldFile();
    if (!is_file($file)) return $holds = [];
    $fh = @fopen($file, 'r');
    if (!$fh || !flock($fh, LOCK_SH)) return ['unavailable' => true];
    $data = json_decode(stream_get_contents($fh), true);
    fclose($fh);
    return $holds = is_array($data) ? $data : ['unavailable' => true];
}

function vmhHold(string $ref, string $vendor = ''): ?string {
    $holds = vmhHolds();
    if (!empty($holds['unavailable'])) return 'Paused';
    return $holds[vmhHoldKey($ref)] ?? $holds[vmhHoldKey($ref, $vendor)] ?? null;
}

function vmhSetHold(string $ref, string $vendor, string $status): bool {
    $fh = @fopen(vmhHoldFile(), 'c+');
    if (!$fh || !flock($fh, LOCK_EX)) return false;
    $json = stream_get_contents($fh);
    $holds = $json === '' ? [] : json_decode($json, true);
    if (!is_array($holds)) { fclose($fh); return false; }
    $key = vmhHoldKey($ref, $vendor);
    if ($status === 'Live') unset($holds[$key]);
    else $holds[$key] = $status;
    $encoded = json_encode((object)$holds);
    rewind($fh);
    $ok = fwrite($fh, $encoded) === strlen($encoded) && ftruncate($fh, strlen($encoded)) && fflush($fh);
    fclose($fh);
    if ($ok) vmhNotifyChange();
    return $ok;
}

function vmhNotifyChange(): void {
    @file_put_contents(vmhRouteCache() . '.outcome', bin2hex(random_bytes(12)), LOCK_EX);
}

if ($normalizedRoute === 'survey/availability' && $method === 'POST') {
    header('Cache-Control: private, no-store');
    $data = [];
    foreach (array_slice((array)($body['items'] ?? []), 0, 500) as $item) {
        $ref = (string)($item['ref'] ?? '');
        $vendor = (string)($item['vendor'] ?? '');
        $data[] = vmhHold($ref, $vendor);
    }
    echo json_encode(['success' => true, 'data' => $data]);
    exit;
}

if ($normalizedRoute === 'survey/set-status' && $method === 'POST') {
    header('Cache-Control: private, no-store');
    if (!vmhStaffInventory(7)) {
        http_response_code(403);
        echo json_encode(['success' => false, 'message' => 'Sign in again with survey assignment permission.']);
        exit;
    }
    $ref = trim((string)($body['ref'] ?? ''));
    $vendor = trim((string)($body['vendor'] ?? ''));
    $status = $body['status'] ?? '';
    if (!preg_match('/^VMH[A-Z0-9_-]{1,125}$/iD', $ref) || !in_array($status, ['Live','Paused','Closed'], true)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'message' => 'Invalid study reference or status.']);
        exit;
    }
    if (!vmhSetHold($ref, $vendor, $status)) {
        http_response_code(503);
        echo json_encode(['success' => false, 'message' => 'Could not save study status. Please retry.']);
        exit;
    }
    echo json_encode(['success' => true, 'status' => $status]);
    exit;
}
