<?php
declare(strict_types=1);

require_once __DIR__ . '/tnb-history.php';

// The supplier key stays on the gateway. Never forward it to an editable URL.
function tnbGet(string $path): array {
    static $key = null;
    if ($key === null) {
        try {
            $stmt = getDbConnection()->prepare('SELECT access_key FROM smr_feed_credentials WHERE client_code = ?');
            $stmt->execute(['TNB_GLOBAL']);
            $key = $stmt->fetchColumn();
        } catch (Throwable $e) {
            $key = false;
        }
    }
    if (!$key) return [0, null];
    $ch = curl_init('https://supply-api.tnbglobalconnect.com/api/v1/' . $path);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT => 8, CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_HTTPHEADER => ['Accept: application/json', 'ob-partner-access-key: ' . $key],
    ]);
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    $data = $raw ? json_decode($raw, true) : null;
    // PHP decodes both {} and [] as an empty associative array. Only an
    // explicit list from TNB may clear the entire inventory.
    if ($path === 'surveys' && ($data['Surveys'] ?? null) === []
        && !is_array(json_decode($raw)->Surveys ?? null)) return [$code, null];
    return [$code, $code === 200 && empty($data['hasError']) ? $data : null];
}

function tnbRows(array $client, array $items, array $languages): array {
    $result = [];
    foreach ($items as $item) {
        if (!is_array($item) || !ctype_digit((string)($item['SurveyId'] ?? ''))) continue;
        $url = parse_url($item['SurveyUrl'] ?? '');
        $host = strtolower($url['host'] ?? '');
        if (($url['scheme'] ?? '') !== 'https' || !str_ends_with($host, '.tnbglobalconnect.com')) continue;
        // Supplier survey numbers overlap with Zamplia's numeric IDs.
        $item['survey_id'] = 'TNB-' . $item['SurveyId'];
        $language = $languages[$item['LanguageId'] ?? 0] ?? [];
        $item['language'] = $language['Name'] ?? '—';
        $item['country'] = $language['CountryCode'] ?? 'Global';
        $item['deviceTypes'] = array_values(array_filter(['Desktop', 'Mobile', 'Tablet'],
            fn($d) => !empty($item[$d . 'Allowed'])));
        $item['endDate'] = $item['EndDate'] ?? null;
        $item['status'] = 'Live';
        $result[] = normalizeExternalClientSurvey($item, $client);
    }
    return $result;
}

function tnbFeed(array $client, bool $refresh, &$status): array {
    $file = sys_get_temp_dir() . '/smr_tnb_inventory_v2.json';
    // A single worker checks the feed for all open dashboards on this host.
    $lock = @fopen($file . '.lock', 'c');
    if ($lock) flock($lock, LOCK_EX);
    try {
        return tnbSnapshot($client, $refresh, $status, $file);
    } finally {
        if ($lock) fclose($lock);
    }
}

function tnbSnapshot(array $client, bool $refresh, &$status, string $file): array {
    $cached = json_decode((string)@file_get_contents($file), true);
    // Retry a failed request quickly. A successful empty allocation is authoritative.
    // Leave room for network latency within a 15-second dashboard poll.
    $ttl = !empty($cached['status']['ok']) ? 12 : 15;
    if (is_array($cached) && time() - ($cached['checked'] ?? 0) < ($refresh ? 2 : $ttl)) {
        $status = $cached['status'];
        return $cached['rows'];
    }
    [$http, $data] = tnbGet('surveys');
    $items = ($data['status'] ?? 'ok') === 'ok' ? ($data['Surveys'] ?? null) : null;
    if (!is_array($items) || !array_is_list($items)) $items = null;
    $rows = [];
    if (is_array($items)) {
        $langFile = sys_get_temp_dir() . '/smr_tnb_languages.json';
        $languages = json_decode((string)@file_get_contents($langFile), true) ?: [];
        if ($items && (!$languages || time() - filemtime($langFile) > 86400)) {
            [, $collection] = tnbGet('collection/languages');
            if (!empty($collection['Languages'])) {
                $languages = array_column($collection['Languages'], null, 'Id');
                @file_put_contents($langFile, json_encode($languages), LOCK_EX);
            }
        }
        $rows = tnbRows($client, $items, $languages);
    } elseif ($http === 0 || $http === 429 || $http >= 500) {
        // Preserve recent inventory for staff reference only. Unverified surveys
        // are excluded from all live feeds and cannot be launched.
        if (time() - ($cached['lastSuccess'] ?? 0) < 600) {
            foreach ($cached['rows'] ?? [] as $row) {
                $row['status'] = 'Unavailable';
                $rows[] = $row;
            }
        }
    }
    // TNB can return allocations past their end date. Keep them out of the live router.
    $received = is_array($items) ? count($items) : 0;
    $ok = is_array($items) && count(array_unique(array_column($rows, 'survey_id'))) === $received;
    $closed = [];
    $rows = array_values(array_filter($rows, function ($row) use (&$closed) {
        $end = substr((string)$row['SurveyEndDate'], 0, 10);
        if ($end && $end < gmdate('Y-m-d')) {
            $closed[] = $end;
            return false;
        }
        return true;
    }));
    $checked = time();
    $recorded = $ok && tnbRecord(array_column($rows, 'survey_id'), $checked);
    $status = [
        'recorded' => $recorded, 'checked' => $checked,
        'revision' => hash('sha256', json_encode([$ok, $http, $rows])),
        'http' => $http, 'ok' => $ok, 'received' => $received, 'count' => is_array($items) ? count($rows) : 0,
        'lastSuccess' => $ok ? $checked : ($cached['lastSuccess'] ?? null),
        'expired' => count($closed), 'lastEnd' => $closed ? max($closed) : null,
    ];
    $tmp = tempnam(sys_get_temp_dir(), 'tnb-inventory-');
    if ($tmp && file_put_contents($tmp, json_encode(['checked' => time(), 'lastSuccess' => $status['lastSuccess'], 'status' => $status, 'rows' => $rows]), LOCK_EX)) {
        if (!@rename($tmp, $file)) @unlink($tmp);
    }
    return $rows;
}

function tnbDetails(string $type, string $id): void {
    $rows = [];
    foreach (getActiveClientsForMarketplace() as $client) {
        if (strtoupper(trim($client['client_code'] ?? '')) === 'TNB_GLOBAL') {
            $rows = tnbFeed($client, false, $status);
            break;
        }
    }
    $survey = array_column($rows, null, 'survey_id')['TNB-' . $id] ?? null;
    if (!$survey) {
        echo json_encode(['success' => false, 'message' => 'This TNB survey is no longer available.']);
        return;
    }
    $result = ['survey' => $survey];
    foreach (['qualifications' => 'Qualifications', 'quotas' => 'Quotas'] as $field => $key) {
        if ($type !== 'details' && $field !== $type) continue;
        [, $data] = tnbGet("survey-$field/$id");
        if (!is_array($data[$key] ?? null)) {
            echo json_encode(['success' => false, 'message' => 'TNB could not load the survey details.']);
            return;
        }
        $result[$field] = $field === 'quotas' ? $data[$key] : array_map(fn($q) => $q + [
            'QuestionID' => $q['QualificationId'] ?? '',
            'QuestionType' => $q['QualificationTypeId'] ?? '',
            'AnswerCodes' => $q['OptionCodes'] ?? [],
        ], $data[$key]);
    }
    echo json_encode(['success' => true, 'data' => $type === 'details' ? $result : $result[$type]]);
}
