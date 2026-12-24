<?php
// Isolated regression test. No gateway, supplier or production database access.
require_once __DIR__ . '/../public/api/assignments.php';
function checkAssignment(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
$ref = 'VMH-S' . str_repeat('A', 18);
$row = [
    'vendor_id' => 'TEST', 'project_id' => '123', 'vendor_name' => 'Test panel',
    'vendor_cpi' => 1.5, 'quota_limit' => 25, 'complete_count' => 7, 'status' => 'Paused',
    'entry_link' => "/project/$ref?uid=[RESPONDENT_ID]",
];
checkAssignment(vmhAssignmentExists([$row], ' test ', '123', $ref), 'Case and whitespace');
checkAssignment(vmhAssignmentExists([$row], 'TEST', $ref, $ref), 'VMH ID alias');
checkAssignment(!vmhAssignmentExists([$row], 'OTHER', '123', $ref), 'Independent vendor');
if (!in_array('sqlite', PDO::getAvailableDrivers(), true)) exit;
$remote = [];
$fail = false;
function vmhSupabaseReq($method, $path, $data = null, $headers = []): array {
    global $remote, $fail;
    if ($method === 'GET') return ['ok' => true, 'data' => $remote];
    checkAssignment($method === 'POST' && $path === 'smr_vendor_allotments', 'No update on create');
    if ($fail) return ['ok' => false];
    $remote[] = $data;
    return ['ok' => true];
}
$db = new PDO('sqlite::memory:');
$db->exec('CREATE TABLE vendor_allotments (id INTEGER PRIMARY KEY, vendor_id TEXT, project_id TEXT,
    vendor_name TEXT, vendor_cpi REAL, quota_limit INTEGER, complete_count INTEGER, status TEXT, entry_link TEXT,
    UNIQUE(vendor_id, project_id))');
$file = tempnam(sys_get_temp_dir(), 'vmh-test-allot-');
try {
    checkAssignment(vmhCreateAssignment($db, $row, $ref, $file) === 1, 'First create');
    $before = file_get_contents($file);
    $updated = array_replace($row, ['vendor_cpi' => 9, 'quota_limit' => 99, 'complete_count' => 0, 'status' => 'Active']);
    checkAssignment(vmhCreateAssignment($db, $updated, $ref, $file) === null, 'Duplicate rejected');
    $saved = $db->query('SELECT * FROM vendor_allotments')->fetch(PDO::FETCH_ASSOC);
    checkAssignment($saved['status'] === 'Paused' && $saved['vendor_cpi'] == 1.5 && $saved['quota_limit'] == 25
        && $saved['complete_count'] == 7 && count($remote) === 1 && file_get_contents($file) === $before, 'Terms unchanged');
    $other = array_replace($row, ['vendor_id' => 'OTHER']);
    checkAssignment(vmhCreateAssignment($db, $other, $ref, $file) === 2, 'Same survey, different vendor');
    $onlyRemote = array_replace($row, ['vendor_id' => 'REMOTE']);
    $remote[] = $onlyRemote;
    checkAssignment(vmhCreateAssignment($db, $onlyRemote, $ref, $file) === null, 'Remote duplicate');
    $onlyFile = array_replace($row, ['vendor_id' => 'MIRROR']);
    vmhAssignmentMirror($file, $onlyFile);
    checkAssignment(vmhCreateAssignment($db, $onlyFile, $ref, $file) === null, 'File duplicate');
    $fail = true;
    try {
        vmhCreateAssignment($db, array_replace($row, ['vendor_id' => 'FAIL']), $ref, $file);
        throw new LogicException('Remote write failure must stop creation');
    } catch (RuntimeException $e) {
        checkAssignment($db->query('SELECT COUNT(*) FROM vendor_allotments')->fetchColumn() == 2, 'Local rollback');
    }
    vmhAssignmentMirror($file, $updated, true);
    $edited = vmhAssignmentMirror($file)[0];
    checkAssignment($edited['vendor_cpi'] == 9 && $edited['complete_count'] == 7, 'Explicit edit keeps completes');
    echo "PASS assignment creation, vendor isolation, duplicates, rollback and explicit edit\n";
} finally {
    unlink($file);
}
