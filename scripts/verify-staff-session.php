<?php
declare(strict_types=1);

// Exercise only local PHP sessions. No database, remote login or live staff credentials.
if (PHP_SAPI !== 'cli') exit;
const SMR_SESSION_TOKEN = 'local-session-test';
$normalizedRoute = '';
require __DIR__ . '/../public/api/compliance.php';
require __DIR__ . '/../public/api/study-routing.php';
function verifySession(bool $ok, string $reason): void {
    if (!$ok) throw new RuntimeException($reason);
}
$_SERVER['HTTP_X_SMR_AUTH'] = SMR_SESSION_TOKEN;
verifySession(!vmhStaffInventory(), 'A token alone must not grant access');
verifySession(complianceLogin(0, 12, ['username' => 'staff-test', 'role_id' => 2, 'menu_permissions' => [7, 704]]), 'Login');
$_COOKIE['SMRRecords'] = session_id();
$settings = session_get_cookie_params();
verifySession($settings['secure'] && $settings['httponly'] && $settings['samesite'] === 'Strict' && $settings['path'] === '/api/', 'Cookie policy');
verifySession($settings['lifetime'] === SMR_SESSION_SECONDS && (int)ini_get('session.gc_maxlifetime') === SMR_SESSION_SECONDS, 'Browser and PHP lifetimes');
$session = null;
verifySession(vmhStaffInventory(0, $session) && $session['userId'] === 12 && $session['username'] === 'staff-test', 'Restore staff account');
verifySession(vmhStaffInventory(7) && !vmhStaffInventory(10), 'Module permissions');
verifySession(complianceSession(), 'Reopen session');
$_SESSION['until'] = time() - 1;
session_write_close();
verifySession(!vmhStaffInventory(), 'Expired session');
verifySession(complianceSession(), 'Destroy session');
session_destroy();
verifySession(!vmhStaffInventory(), 'Logged-out session');
unset($_COOKIE['SMRRecords']);
session_id('');
verifySession(complianceLogin(0, 0, ['role_id' => 8]), 'Vendor login');
$_COOKIE['SMRRecords'] = session_id();
verifySession(!vmhStaffInventory(), 'A vendor cannot read private inventory');
if (complianceSession()) session_destroy();
echo "PASS staff session persistence, permissions, expiry, logout and vendor isolation\n";
