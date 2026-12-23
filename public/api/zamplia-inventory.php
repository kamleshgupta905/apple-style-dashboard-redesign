<?php
declare(strict_types=1);

// Only a successful, explicit list can establish that the supplier has zero studies.
function zampliaAllocationRows(array $response): ?array {
    if (empty($response['success'])) return null;
    $raw = $response['raw'] ?? [];
    $result = $raw['result'] ?? $raw;
    if (!is_array($result) || (isset($result['success']) && !$result['success'])) return null;
    $rows = $result['data'] ?? $raw['data'] ?? $result;
    if (!is_array($rows) || !array_is_list($rows)) return null;
    if (!$rows && (empty($response['explicitEmpty']) || !empty($result['TotalCount']))) return null;
    foreach ($rows as $row) {
        $id = $row['SurveyId'] ?? $row['survey_id'] ?? $row['id'] ?? null;
        if (!is_scalar($id) || trim((string)$id) === '') return null;
    }
    return $rows;
}

function zampliaInventory(string $file, bool $force): array {
    // Serialize refreshes and atomically replace the cache so readers never see a partial list.
    $lock = @fopen($file . '.lock', 'c');
    if ($lock) flock($lock, LOCK_EX);
    try {
        $cache = json_decode((string)@file_get_contents($file), true);
        $last = $cache['status'] ?? [];
        $age = time() - ($last['checked'] ?? 0);
        $ttl = ($last['state'] ?? '') === 'ready' && !empty($cache['rows']) ? 55 : 10;
        if (!$force && $age < $ttl && is_array($cache['rows'] ?? null)) return $cache;

        $response = zampliaRequest('/Surveys/GetAllocatedSurveys');
        $rows = zampliaAllocationRows($response);
        $checked = time();
        if ($rows !== null) {
            $status = ['state' => 'ready', 'checked' => $checked,
                'lastSuccess' => $checked, 'lastCount' => count($rows)];
        } else {
            // Preserve the last verified count for staff only. Never route a stale study.
            $status = ['state' => 'unavailable', 'checked' => $checked,
                'lastSuccess' => $last['lastSuccess'] ?? null, 'lastCount' => $last['lastCount'] ?? null];
        }
        $snapshot = ['rows' => $rows ?? [], 'status' => $status];
        $tmp = @tempnam(dirname($file), 'vmh-zamp-');
        if ($tmp) {
            $json = json_encode($snapshot);
            if ($json === false || @file_put_contents($tmp, $json) !== strlen($json)
                || !@rename($tmp, $file)) @unlink($tmp);
        }
        return $snapshot;
    } finally {
        if ($lock) fclose($lock);
    }
}
