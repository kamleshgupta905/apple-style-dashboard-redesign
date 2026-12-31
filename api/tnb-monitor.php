<?php
declare(strict_types=1);

// Hostinger invokes this file once a minute. Never start a loop from an HTTP request.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$started = hrtime(true);
$lock = fopen(sys_get_temp_dir() . '/smr-tnb-monitor.lock', 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) exit(1);
define('SMR_TNB_WORKER', true);
$_SERVER['REQUEST_METHOD'] = 'GET';
require __DIR__ . '/index.php';

// Reuse the installed Hostinger schedule. Release the TNB lock before any
// reconciliation network calls so a slow supplier cannot delay the next check.
register_shutdown_function(static function () use ($lock) {
    global $normalizedRoute, $method;
    flock($lock, LOCK_UN);
    require_once __DIR__ . '/study-routing.php';
    require_once __DIR__ . '/postbacks.php';
    require_once __DIR__ . '/zamplia-reconciliation.php';
    vmhZamWorker();
});

$client = null;
foreach (getActiveClientsForMarketplace() as $candidate) {
    if (strtoupper(trim($candidate['client_code'] ?? '')) === 'TNB_GLOBAL') {
        $client = $candidate;
        break;
    }
}
if (!$client) {
    fwrite(STDERR, "TNB is inactive or the directory is unavailable.\n");
    exit(1);
}

// Schedule from the original start, so network latency does not accumulate.
$failed = false;
foreach ([0, 15, 30, 45] as $offset) {
    $remaining = $started + $offset * 1000000000 - hrtime(true);
    if ($remaining > 0) time_nanosleep(intdiv($remaining, 1000000000), $remaining % 1000000000);
    try {
        $status = null;
        tnbFeed($client, true, $status);
        if (!empty($status['ok']) && !empty($status['recorded']) && tnbHeartbeat((int)$status['checked'])) {
            echo gmdate('c', $status['checked']) . " TNB history checked\n";
        } else {
            $failed = true;
            fwrite(STDERR, gmdate('c') . " TNB check unavailable\n");
            if (in_array($status['http'] ?? 0, [401, 403, 429], true)) break;
        }
    } catch (Throwable $e) {
        $failed = true;
        fwrite(STDERR, gmdate('c') . " TNB check failed\n");
    }
}
exit($failed ? 1 : 0);
