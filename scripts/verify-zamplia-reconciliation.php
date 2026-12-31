<?php
// In-memory receipts and deterministic supplier replies only. No network or live leads.
declare(strict_types=1);
$normalizedRoute = '';
require __DIR__.'/../public/api/study-routing.php';
require __DIR__.'/../public/api/postbacks.php';
require __DIR__.'/../public/api/zamplia-reconciliation.php';
function getDbConnection(): PDO { static $conn; return $conn ??= new PDO('sqlite::memory:'); }
function vmhIsPlaceholderUid(string $uid): bool { return $uid==='[UID]'; }
function vmhTestOutcome(string $uid, array $flags): bool { return str_starts_with($uid,'test_'); }
function computeSha3Hash(string $uid): string { return 'test'; }
function zampliaRequest(string $path, array $params): array {
    if ($path !== '/Surveys/GenerateLink' || $params['TransactionId']!=='id+007') throw new RuntimeException('Entry mismatch');
    return ['success'=>true,'data'=>[['LiveLink'=>'https://res.zamplia.com/?sid=34&uid=id%2B007']]];
}
function checkZam(bool $valid,string $case): void {
    if (!$valid) throw new RuntimeException($case);
    echo "PASS $case\n";
}
$db = vmhPostbackDb();
vmhZamInit($db);
$now = time()+5;
[$current,$prior] = vmhZamMonths($now);
checkZam(vmhZamMonths(strtotime('2027-01-31 UTC'))===['2027-01','2026-12'],'Year rollover');
$link = vmhDestination(['id'=>'34','source'=>'zamplia','url'=>'','status'=>'live'],'id+007','');
checkZam($link==='https://res.zamplia.com/?sid=34&uid=id%2B007','Generated entry preserves exactly one respondent ID');
$empty = ['data'=>[['Type'=>'PositiveReconcile','UIDs'=>[]],['Type'=>'NegativeReconcile','UIDs'=>[]]],'TotalCount'=>2];
checkZam(vmhZamReport($empty)===[[],[]],'Two empty groups mean zero respondent IDs');
foreach ([[],['data'=>[],'TotalCount'=>2],['data'=>[['Type'=>'NegativeReconcile','UIDs'=>[false]]]],
    ['data'=>[['Type'=>'Unknown','UIDs'=>[1]]]]] as $bad) {
    try { vmhZamReport($bad); throw new LogicException('Malformed report accepted'); } catch (RuntimeException $e) {}
}
function receipt(string $uid, string $id, int $status=1, string $provider='zamplia', ?float $rate=2.0): string {
    return vmhStoreReceipt(vmhPostbackDb(),'A',vmhStudyId($id,$provider),$uid,'ZAMP_GLOBAL',$id,$status,$rate,true);
}
$txn = receipt('701','34');
$foreign = receipt('701','34',1,'partner:ss');
receipt('702','35');
receipt('703','36');
receipt('703','37');
receipt('704','38',2);
receipt('705','39');
receipt('706','40');
receipt('707','41');
receipt('708','42');
receipt('709','43',1,'zamplia',null);
receipt('0011','44');
receipt('test_01','45');
receipt('CaseA','46');
receipt('777','47');
vmhStoreReceipt($db,'A',vmhStudyId('48','zamplia'),'900','OTHER','48',1,2,true);
$left=1;
checkZam(vmhZamDecision($db,['respondent'=>'900','first_seen'=>$now],static fn()=>[], $left)[0]==='unverified','Wrong buyer blocked');
$body = $empty;
$body['data'][0]['UIDs'] = ['702',705];
$body['data'][1]['UIDs'] = [701,701,703,704,705,706,707,708,709,11,'test_01','casea',777,888];
$other = $empty;
$other['data'][1]['UIDs'] = [777];
$checks = $sessions = 0;
$unavailable = false;
$read = static function($path,$args) use (&$checks,&$sessions,&$body,&$other,$current,&$unavailable) {
    if ($path==='/Reconciliation/GetReconciliation') {
        $checks++;
        if ($args['Year'].'-'.$args['Month']===$current) return $body;
        if ($unavailable) throw new RuntimeException('HTTP timeout');
        return $other;
    }
    $sessions++;
    $uid = $args['TransactionId'];
    if ($path!=='/Surveys/getUsersSessionEvents') throw new LogicException('Unexpected endpoint');
    return ['data'=>['TransactionId'=>$uid==='706' ? '999' : $uid,
        'SurveyId'=>$uid==='707' ? '99' : $args['SurveyId'], 'StatusCode'=>$uid==='708' ? 100 : 300]];
};
vmhReceiptQuery($db,'INSERT INTO smr_postback_settings VALUES (?,?)',['vendor:a','https://vendor.invalid/webhook']);
$events = [];
$send = static function($url,$payload) use (&$events) { $events[]=$payload; return true; };
vmhDeliverReceipt($db,$txn,$send);
vmhZamSync($db,$now,$read);
$state = vmhZamStatus($db,true);
$decisions = array_column($state['items'],'decision','respondent');
checkZam($state['ok'] && $state['rejected']===1 && $state['months'][$current]['negative']===13,'One exact rejection, duplicate feed UID counted once');
checkZam(!isset($decisions[702]) && $decisions[703]==='ambiguous' && $decisions[704]==='unverified'
    && $decisions[705]==='conflict' && $decisions[777]==='conflict','Positive, multiple studies, terminate and conflicts protected');
checkZam($decisions[706]==='id_mismatch' && $decisions[707]==='id_mismatch' && $decisions[708]==='session_review'
    && $decisions[709]==='missing_rate','Supplier survey and transaction verification, session and rate guards');
checkZam($decisions['test_01']==='excluded' && $decisions[11]==='unmatched' && $decisions['casea']==='unmatched'
    && $decisions[888]==='unmatched','No UID coercion, test or unmatched billing');
checkZam(!isset(vmhZamStatus($db,false)['items']) && !isset(vmhZamStatus($db,false)['months']),'Public heartbeat contains no respondent or financial data');
checkZam($db->query('SELECT txn FROM smr_survey_receipts WHERE rejected_at IS NOT NULL')->fetchAll(PDO::FETCH_COLUMN)===[$txn],
    'Same ID with another supplier untouched');
vmhDeliverReceipt($db,$txn,$send);
vmhZamSync($db,$now+60,$read);
checkZam($checks===2 && $sessions===4,'Poll interval and verification budget');
vmhZamSync($db,$now+905,$read);
vmhDeliverReceipt($db,$txn,$send);
checkZam(array_column($events,'status')===[1,5] && $events[1]['amount']===-2.0 && $events[1]['transactionId']===$txn
    && !vmhReverseComplete($db,$txn),'Replayed report and webhook produce a single reversal with the original CPI and transaction');
$body['data'][1]['UIDs'][]='702';
$unavailable = true;
$failed = vmhZamSync($db,$now+1810,$read);
checkZam(!$failed['ok'] && $failed['checked']===$now+905 && $failed['months']===$state['months'],'Partial report cannot replace the last successful totals');
