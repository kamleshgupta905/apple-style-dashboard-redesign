<?php
// Isolated database. Never load production credentials or contact a vendor.
require __DIR__.'/../public/api/postbacks.php';
function getDbConnection(): PDO {
    static $pdo;
    if (!$pdo) {
        $pdo = new PDO('sqlite::memory:');
        $pdo->setAttribute(PDO::ATTR_ERRMODE,PDO::ERRMODE_EXCEPTION);
    }
    return $pdo;
}
function vmhNotifyChange(): void {}
function vmhSupabaseReq(...$params): array { return ['ok'=>true,'data'=>[]]; }
function computeSha3Hash(string $uid): string { return 'fixture'; }
function checkReceipt(bool $result, string $case): void {
    if (!$result) throw new RuntimeException($case);
    echo "PASS $case\n";
}
$db = vmhPostbackDb();
$db->exec("CREATE TABLE vendor_allotments (project_id TEXT, vendor_id TEXT, entry_link TEXT, vendor_cpi DECIMAL(10,2))");
$db->exec("INSERT INTO vendor_allotments VALUES ('92','A','/project/VMH-S1?uid=[UID]',2.00),
    ('92','B','/project/VMH-S1?uid=[UID]',4.75), ('92','C','/project/VMH-S2?uid=[UID]',3.00)");
checkReceipt(vmhReceiptRate($db,'A','VMH-S1','92') === 2.0 && vmhReceiptRate($db,'B','VMH-S1','92') === 4.75,
    'Vendor-specific CPI');
checkReceipt(vmhReceiptRate($db,'C','VMH-S1','92') === null && vmhReceiptRate($db,'A','VMH-S3','9') === null,
    'No fallback to another provider, default CPI or buyer price');
$key = bin2hex(random_bytes(18));
foreach (['vendor:a'=>'https://vendor.invalid/events','client:client1'=>hash('sha256',$key),'client:client2'=>hash('sha256','other')] as $id=>$v)
    vmhReceiptQuery($db,'INSERT INTO smr_postback_settings VALUES (?,?)',[$id,$v]);
$events = [];
$receiver = static function($url,$payload) use (&$events) {
    if ($url !== 'https://vendor.invalid/events') throw new RuntimeException('wrong partner');
    $events[] = $payload;
    return true;
};
$id = vmhStoreReceipt($db,'A','VMH-S1','r1','CLIENT1','92',1,2.0,true);
vmhDeliverReceipt($db,$id,$receiver);
$id2 = vmhStoreReceipt($db,'A','VMH-S1','r1','CLIENT1','92',1,4.0,true);
vmhDeliverReceipt($db,$id2,$receiver);
checkReceipt($id === $id2 && count($events)===1 && $events[0]['transactionId']===$id
    && $events[0]['amount']===2.0 && $events[0]['cpi']===2.0 && $events[0]['projectId']==='VMH-S1'
    && !str_contains(json_encode($events),'CLIENT1'), 'Deduplicated complete and stable private pricing');
checkReceipt(vmhRejectReceipt($db,'CLIENT1','bad',['transactionId'=>$id])[0]===403
    && vmhRejectReceipt($db,'CLIENT2','other',['transactionId'=>$id])[0]===409
    && vmhRejectReceipt($db,'CLIENT1',$key,['transactionId'=>$id,'respondentId'=>'other'])[0]===409, 'Wrong key, buyer or respondent denied');
$lookup = ['projectId'=>'92','respondentId'=>'r1'];
for ($i=0;$i<2;$i++) {
    if (vmhRejectReceipt($db,'CLIENT1',$key,$lookup)!==[200,$id]) throw new RuntimeException('Rejection mismatch');
    vmhDeliverReceipt($db,$id,$receiver);
}
checkReceipt(count($events)===2 && $events[1]['status']===5 && $events[1]['transactionId']===$id
    && $events[1]['eventId']!==$events[0]['eventId'] && $events[1]['amount']===-2.0
    && $events[1]['cpi']===2.0, 'One linked reversal even on replay');
foreach ([2,3,4] as $status) {
    $other = vmhStoreReceipt($db,'A','VMH-S'.$status,'r1','CLIENT1','92'.$status,$status,1.25,true);
    vmhDeliverReceipt($db,$other,$receiver);
    checkReceipt($other!==$id && end($events)['status']===$status && end($events)['amount']===0
        && vmhRejectReceipt($db,'CLIENT1',$key,['transactionId'=>$other])[0]===409, "Exit $status has own transaction, no credit or reversal");
}
$retry = vmhStoreReceipt($db,'A','VMH-S6','r2','CLIENT1','61',1,1.9,true);
vmhDeliverReceipt($db,$retry,static fn()=>false);
vmhRejectReceipt($db,'CLIENT1',$key,['transactionId'=>$retry]);
vmhDeliverReceipt($db,$retry,$receiver);
checkReceipt(count($events)===5, 'Failed POST is deferred');
vmhReceiptQuery($db,'UPDATE smr_survey_receipts SET due_at=0 WHERE txn=?',[$retry]);
vmhDeliverReceipt($db,$retry,$receiver);
checkReceipt(array_column($events,'status')===[1,5,2,3,4,1,5], 'Retry completes before reversal');
$silent = vmhStoreReceipt($db,'B','VMH-S1','r1','CLIENT1','92',1,3.2,false);
vmhDeliverReceipt($db,$silent,$receiver);
checkReceipt(count($events)===7 && vmhRejectReceipt($db,'CLIENT1',$key,$lookup)[0]===409,
    'Disabled delivery and ambiguous buyer matches');
foreach (['http://example.invalid','https://localhost','https://127.0.0.1','https://user@private.invalid','https://example.invalid:8080'] as $url)
    if (vmhPostbackTarget($url)) throw new RuntimeException('Unsafe endpoint');
echo "PASS Endpoint restrictions\n";
