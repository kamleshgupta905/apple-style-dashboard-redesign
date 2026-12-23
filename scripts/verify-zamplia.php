<?php
declare(strict_types=1);

require __DIR__ . '/../public/api/zamplia-inventory.php';

function zampliaRequest(string $endpoint): array {
    global $reply, $calls;
    if ($endpoint !== '/Surveys/GetAllocatedSurveys') throw new RuntimeException('Wrong endpoint');
    $calls++;
    return $reply;
}
function checkInventory(bool $test): void {
    if (!$test) throw new RuntimeException('Zamplia inventory check failed');
}

$file = tempnam(sys_get_temp_dir(), 'vmh-test-');
$calls = 0;
try {
    $rows = array_map(fn($id) => ['SurveyId' => $id], range(1, 628));
    $good = ['success' => true, 'raw' => ['result' => ['success' => true, 'data' => $rows]]];
    $reply = $good;
    $first = zampliaInventory($file, false);
    checkInventory($first['rows'] === $rows && $first['status']['state'] === 'ready');
    checkInventory(zampliaInventory($file, false) === $first && $calls === 1);
    foreach ([
        ['success' => false],
        ['success' => true, 'raw' => ['result' => ['success' => false, 'data' => $rows]]],
        ['success' => true, 'raw' => ['result' => ['data' => []]]],
        ['success' => true, 'raw' => ['result' => ['data' => [['invalid' => true]]]]],
        ['success' => true, 'explicitEmpty' => true, 'raw' => ['result' => ['TotalCount' => 1, 'data' => []]]],
    ] as $reply) {
        $outage = zampliaInventory($file, true);
        checkInventory($outage['status']['state'] === 'unavailable' && $outage['rows'] === []);
        checkInventory($outage['status']['lastCount'] === 628);
    }
    $reply = ['success' => true, 'explicitEmpty' => true, 'raw' => ['result' => ['TotalCount' => 0, 'data' => []]]];
    $empty = zampliaInventory($file, true);
    checkInventory($empty['status']['state'] === 'ready' && $empty['status']['lastCount'] === 0);
    checkInventory(zampliaAllocationRows(['success' => true, 'explicitEmpty' => true, 'raw' => ['result' => []]]) === []);
    $reply = $good;
    checkInventory(zampliaInventory($file, true)['rows'] === $rows);
    echo "PASS Zamplia response validation, cache, outage, explicit empty and recovery\n";
} finally {
    @unlink($file);
    @unlink($file . '.lock');
}
