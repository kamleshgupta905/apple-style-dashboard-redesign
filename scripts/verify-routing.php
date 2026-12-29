<?php
// php scripts/verify-routing.php. No network, account or database access.
$normalizedRoute = '';
$DATA_DIR = sys_get_temp_dir() . '/vmh-qa-' . bin2hex(random_bytes(6));
require_once __DIR__ . '/../public/api/availability.php';
require_once __DIR__ . '/../public/api/study-routing.php';

function checkRouting(bool $ok, string $case): void {
    if (!$ok) throw new RuntimeException($case);
}

checkRouting(vmhStaffRole(['role_id' => 2, 'role_name' => 'Manager', 'is_active' => 'Y']), 'Manager view');
checkRouting(vmhStaffRole(['role_id' => 1, 'role_name' => 'Admin']), 'Administrator view');
checkRouting(vmhStaffRole(['role_id' => 4, 'role_name' => 'Super Admin']), 'Super Admin view');
checkRouting(vmhStaffRole(['role_id' => 1, 'role_name' => 'Developer']), 'Developer view');
checkRouting(vmhStaffRole(['role_id' => 5, 'role_name' => 'Employee']), 'Non-vendor employee view');
checkRouting(vmhStaffRole(['role_id' => 6, 'role_name' => 'Vendor Manager']), 'Staff managing vendors');
foreach ([['role_id' => 3], ['role_id' => 8], ['role_id' => 2, 'role_name' => 'Vendor'],
          ['role_id' => 1, 'is_active' => 'N'], ['role_id' => 2, 'status' => 'inactive'], []] as $account) {
    checkRouting(!vmhStaffRole($account), 'Vendor, inactive or unknown account must not get staff inventory');
}

require_once __DIR__ . '/../public/api/supply.php';
// Simulate independent holds without touching any gateway or database.
mkdir($DATA_DIR, 0700);
$held = vmhStudyId('held-study');
$panelOnly = vmhStudyId('one-panel');
try {
    file_put_contents(vmhHoldFile(), json_encode([
        vmhHoldKey($held) => 'Paused',
        vmhHoldKey($panelOnly, 'QA') => 'Paused',
    ]));
    file_put_contents($DATA_DIR . '/vendor_allotments.json', json_encode([[
        'vendor_id' => 'QA', 'status' => 'Paused', 'entry_link' => '/project/VMHPI999999?uid=[RESPONDENT_ID]',
    ]]));
    checkRouting(vmhStudyBlock('VMHPI999999', 'qa') === 'Paused' && !vmhStudyBlock('VMHPI999999', 'other'), 'Legacy vendor hold');
    checkRouting(vmhHold($held, 'QA') === 'Paused' && vmhHold($held, 'other') === 'Paused', 'Global hold');
    checkRouting(vmhHold($panelOnly, 'qa') === 'Paused' && !vmhHold($panelOnly, 'other'), 'Panel-only hold');
    foreach (['held-study', 'one-panel'] as $id) {
        $assignment = ['vendor_id' => 'QA', 'project_id' => $id, 'status' => 'Active'];
        checkRouting(!vmhSupplyStudies('QA', [$assignment], [$id => ['status' => 'Live']]), 'Hold must suppress supply feed');
    }
} finally {
    unlink($DATA_DIR . '/vendor_allotments.json');
    unlink(vmhHoldFile());
    rmdir($DATA_DIR);
}

// Manual project pauses also apply when the vendor assignment is still active.
function vmhSupabaseReq(string $method, string $path): array {
    checkRouting($method === 'GET' && str_starts_with($path, 'smr_projects?select=project_id,status'), 'Read only project status');
    return ['ok' => true, 'data' => [
        ['project_id' => 'PRJ-42', 'status' => 'Pause'],
        ['project_id' => 'VMHPI000124', 'status' => 'Closed'],
    ]];
}
checkRouting(vmhStudyBlock(vmhStudyId('PRJ-42'), 'QA') === 'Paused', 'Manual project pause');
checkRouting(vmhStudyBlock('VMHPI000124', 'QA') === 'Closed', 'Manual project closure');
checkRouting(vmhStudyBlock('VMHPI000123', 'QA') === null, 'Independent live project');
checkRouting(vmhStudyBlock($panelOnly, 'QA') === 'Paused' && !vmhStudyBlock($panelOnly, 'other'), 'Assignment isolated by vendor');
foreach (['Pause', 'paused', 'ON HOLD', 'Inactive', ''] as $state) {
    checkRouting(vmhBlockedStatus($state) === 'Paused', 'Non-live status ' . $state);
}
checkRouting(!vmhBlockedStatus('Live') && !vmhBlockedStatus('ACTIVE'), 'Live or active assignment');

$panel = ['vendor_id' => 'QA', 'status' => 'Active', 'project_id' => 'manual-1',
    'vendor_cpi' => 1.25, 'quota_limit' => 5, 'complete_count' => 2];
$projects = ['manual-1' => ['status' => 'Live', 'client_name' => 'Private client', 'cpi' => 4.75]];
$feed = vmhSupplyStudies('QA', [$panel], $projects);
$shown = $feed[vmhStudyId('manual-1')];
checkRouting($shown['remaining_quota'] === 3 && $shown['cpi'] === 1.25, 'Partner quota and payout');
checkRouting(!str_contains(json_encode($shown), 'manual-1') && !isset($shown['client_name'])
    && !str_contains($shown['entry_link'], 'key=') && str_contains($shown['entry_link'], '[RESPONDENT_ID]'), 'Partner projection');
foreach ([['vendor_id' => 'Other'], ['status' => 'Paused'], ['complete_count' => 5]] as $change) {
    checkRouting(!vmhSupplyStudies('QA', [array_replace($panel, $change)], $projects), 'Unavailable assignment');
}
$projects['manual-1']['status'] = 'Closed';
checkRouting(!vmhSupplyStudies('QA', [$panel], $projects), 'Closed study');

$number = '52138';
$ss = vmhStudyId($number, 'partner:ss');
$z = vmhStudyId($number, 'zamplia');
$study = [
    'survey_id' => $number, 'client_name' => 'Survey Sherpa',
    'survey_name' => 'Private study ' . $number,
    '_route_source' => 'partner:ss', 'vmh_id' => $ss,
    'live_url' => "https://basecamp.surveysherpa.com/survey?sid=$number&rid={PID}",
];
$other = array_replace($study, ['vmh_id' => $z, '_route_source' => 'zamplia']);
$index = vmhRouteIndex([$study, $other]);
checkRouting($ss !== $z && count($index['byId']) === 2, 'Source collision');
checkRouting($index['legacy'][$number] === '', 'Ambiguous numeric links must stop');
checkRouting(vmhRouteIndex([$study])['legacy'][$number] === $ss, 'Legacy source resolution');
checkRouting(vmhStudyId('VMHPI000123') === 'VMHPI000123', 'Existing VMH number');
$public = json_encode(vmhSupplierRow($study));
checkRouting(str_contains($public, $ss) && !str_contains($public, $number) &&
    !str_contains(strtolower($public), 'sherpa') && !str_contains($public, 'live_url'), 'Supplier projection');
$route = $index['byId'][$ss];
foreach (['', 'https://res.zamplia.com/', 'https://basecamp.surveysherpa.com/?sid=000', 'https://surveysherpa.com.example.org/'] as $bad) {
    checkRouting(vmhDestination(array_replace($route, ['url' => $bad]), 'abc', '') === null, 'Unsafe or mismatched destination');
}
checkRouting(vmhDestination(array_replace($route, ['status' => 'paused']), 'abc', '') === null, 'Paused study');
$choices = [
    'VMH-CURRENT' => ['status'=>'Live', 'cpi'=>10, 'quota_limit'=>2, 'remaining_quota'=>1],
    'VMH-PRIOR' => ['status'=>'Live', 'cpi'=>9, 'quota_limit'=>2, 'remaining_quota'=>1],
    'VMH-FULL' => ['status'=>'Live', 'cpi'=>8, 'quota_limit'=>2, 'remaining_quota'=>0],
    'VMH-HELD' => ['status'=>'Paused', 'cpi'=>7, 'quota_limit'=>2, 'remaining_quota'=>1],
    'VMH-NEXT' => ['status'=>'Live', 'cpi'=>2, 'quota_limit'=>0, 'remaining_quota'=>0],
    'VMH-LAST' => ['status'=>'Live', 'cpi'=>1, 'quota_limit'=>2, 'remaining_quota'=>1],
];
$seen = ['VMH-CURRENT', 'VMH-PRIOR'];
checkRouting(vmhPickNext($choices, $seen) === 'VMH-NEXT', 'Skip attempted, paused and full studies');
$seen[] = 'VMH-NEXT';
checkRouting(vmhPickNext($choices, $seen) === 'VMH-LAST', 'Route to remaining eligible assignment');
$seen[] = 'VMH-LAST';
checkRouting(vmhPickNext($choices, $seen) === null, 'Stop after all assignments are exhausted');
echo "VMH study routing checks passed.\n";
