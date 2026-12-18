<?php
// php scripts/verify-routing.php. No network, account or database access.
$normalizedRoute = '';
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
echo "VMH study routing checks passed.\n";
