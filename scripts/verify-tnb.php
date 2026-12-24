<?php
declare(strict_types=1);

// In-memory database only. No supplier requests, credentials or production records.
require_once __DIR__ . '/../public/api/tnb-history.php';
function checkTnb(bool $ok): void {
    if (!$ok) throw new RuntimeException('TNB history regression');
}

$ids = array_map(fn($id) => "TNB-$id", range(1, 38));
$initial = tnbChange(null, $ids);
checkTnb(!$initial['added'] && !$initial['removed']);
checkTnb(tnbChange($initial['active'], array_reverse($ids)) === null);
$replacement = array_merge(array_slice($ids, 1), ['TNB-39']);
$swap = tnbChange($initial['active'], $replacement);
checkTnb($swap['added'] === ['TNB-39'] && $swap['removed'] === ['TNB-1']);
checkTnb(count(tnbChange($swap['active'], [])['removed']) === 38);
echo "PASS inventory comparison, order independence, replacement and empty feed\n";

if (!in_array('sqlite', PDO::getAvailableDrivers(), true)) exit;
function getDbConnection(): PDO {
    static $db;
    return $db ??= new PDO('sqlite::memory:');
}
getDbConnection()->exec('CREATE TABLE smr_tnb_inventory_events (
    id INTEGER PRIMARY KEY, previous_id INTEGER UNIQUE, observed_at INTEGER,
    active_ids TEXT, added_ids TEXT, removed_ids TEXT)');
foreach ([[], $ids, array_reverse($ids), $replacement, []] as $i => $set) {
    checkTnb(tnbRecord($set, 1000 + $i));
}
$page = tnbHistory(0);
checkTnb(array_column($page['events'], 'count') === [0, 38, 38, 0]);
checkTnb($page['events'][3]['initial'] && $page['events'][1]['time'] === 1003);
checkTnb($page['events'][1]['removed'] === ['TNB-1'] && $page['events'][1]['added'] === ['TNB-39']);
for ($i = 0; $i < 17; $i++) checkTnb(tnbRecord(["TNB-$i"], 2000 + $i));
$page = tnbHistory(0);
checkTnb($page['more'] && count($page['events']) === 20);
$older = tnbHistory($page['events'][19]['id']);
checkTnb(!$older['more'] && count($older['events']) === 1 && $older['events'][0]['initial']);
echo "PASS history persistence, no duplicate events and cursor navigation\n";

getDbConnection()->exec('CREATE TABLE smr_tnb_monitor (
    id INTEGER PRIMARY KEY, checked INTEGER, checks INTEGER, gap_start INTEGER, gap_end INTEGER)');
$now = time();
checkTnb(tnbHeartbeat($now - 120) && tnbMonitorStatus()['delayed']);
checkTnb(tnbHeartbeat($now - 105) && tnbHeartbeat($now - 105));
checkTnb(tnbMonitorStatus()['checks'] === 2 && !tnbMonitorStatus()['gapEnd']);
checkTnb(tnbHeartbeat($now) && tnbHeartbeat($now - 10));
$monitor = tnbMonitorStatus();
checkTnb(!$monitor['delayed'] && $monitor['checks'] === 3 && $monitor['checked'] === $now);
checkTnb($monitor['gapStart'] === $now - 105 && $monitor['gapEnd'] === $now);
echo "PASS background checks, delayed checks and gap reporting\n";
