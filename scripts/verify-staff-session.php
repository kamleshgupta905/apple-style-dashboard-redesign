<?php
declare(strict_types=1);

// Local PHP sessions and an optional in-memory database. No live services or credentials.
if (PHP_SAPI !== 'cli') exit;
const SMR_SESSION_TOKEN = 'local-session-test';
$normalizedRoute = '';
require __DIR__ . '/../public/api/compliance.php';
require __DIR__ . '/../public/api/study-routing.php';
function verifySession(bool $ok, string $reason): void {
    if (!$ok) throw new RuntimeException($reason);
}
$staff = ['id' => 12, 'username' => 'staff-test', 'role_id' => 2, 'menu_permissions' => [7, 704]];
$online = true;
function vmhSupabaseReq(string $method, string $path): array {
    global $staff, $online;
    verifySession($method === 'GET' && str_contains($path, 'id=eq.12&') && !str_contains($path, 'password'), 'Account recheck');
    return ['ok' => $online, 'data' => $online ? [$staff] : null];
}
$_SERVER['HTTP_X_SMR_AUTH'] = SMR_SESSION_TOKEN;
verifySession(!vmhStaffInventory(), 'A token alone must not grant access');
verifySession(complianceLogin(0, 12, $staff), 'Login');
$_COOKIE['SMRRecords'] = session_id();
$settings = session_get_cookie_params();
verifySession($settings['secure'] && $settings['httponly'] && $settings['samesite'] === 'Strict' && $settings['path'] === '/api/', 'Cookie policy');
verifySession($settings['lifetime'] === SMR_SESSION_SECONDS && (int)ini_get('session.gc_maxlifetime') === SMR_SESSION_SECONDS, 'Browser and PHP lifetimes');
$session = null;
verifySession(vmhStaffInventory(0, $session) && $session['userId'] === 12 && $session['username'] === 'staff-test', 'Restore staff account');
verifySession(vmhStaffInventory(7) && !vmhStaffInventory(10), 'Module permissions');
verifySession(SMR_SESSION_SECONDS > 28800 && SMR_SESSION_CHECK * 1000 < 2147483647, 'Renewal window and timer');
verifySession(complianceSession(), 'Simulate an old session at the eight-hour cutoff');
$_SESSION['until'] = time() + 30;
unset($_SESSION['checked']);
session_write_close();
$online = false;
verifySession(!vmhStaffInventory(0, $session, true) && !empty($session['unavailable']), 'Offline recheck');
$online = true;
verifySession(vmhStaffInventory(0, $session, true) && $session['until'] > time() + 28800, 'Upgrade a valid old session');
verifySession(complianceSession(), 'Check saved lifetime');
verifySession($_SESSION['until'] === $session['until'], 'New deadline persisted');
$_SESSION['until'] -= 10 * 3600;
$_SESSION['checked'] -= 10 * 3600;
session_write_close();
verifySession(vmhStaffInventory(0, $session, true) && $session['until'] >= time() + SMR_SESSION_SECONDS - 2, 'Renew after ten hours');
$staff['menu_permissions'] = [7, 701];
verifySession(!vmhStaffInventory(7), 'Removed edit permission');
verifySession(complianceSession(), 'Reopen session');
$_SESSION['until'] = time() - 1;
session_write_close();
verifySession(!vmhStaffInventory(0, $session, true), 'Expired session cannot renew');
verifySession(complianceSession(), 'Destroy session');
session_destroy();
verifySession(!vmhStaffInventory(0, $session, true), 'Logged-out session cannot renew');
verifySession(complianceLogin(0, 12, $staff), 'New sign-in');
$_COOKIE['SMRRecords'] = session_id();
verifySession(complianceSession(), 'Account recheck due');
$_SESSION['checked'] = 0;
session_write_close();
$staff['is_active'] = 'N';
verifySession(!vmhStaffInventory(0, $session, true) && empty($session['unavailable']), 'Disabled account cannot renew');
if (complianceSession()) session_destroy();
unset($_COOKIE['SMRRecords']);
session_id('');
verifySession(complianceLogin(0, 0, ['role_id' => 8]), 'Vendor login');
$_COOKIE['SMRRecords'] = session_id();
verifySession(!vmhStaffInventory(), 'A vendor cannot read private inventory');
if (complianceSession()) session_destroy();
function getDbConnection(): PDO {
    global $db;
    return $db;
}
if (in_array('sqlite', PDO::getAvailableDrivers(), true)) {
    $db = new PDO('sqlite::memory:');
    $db->exec("CREATE TABLE users (id INTEGER, username TEXT, role_id INTEGER, is_active TEXT);
        CREATE TABLE roles (id INTEGER, role TEXT);
        CREATE TABLE menu_permissions (user_id INTEGER, menu_id INTEGER, edit INTEGER);
        INSERT INTO roles VALUES (1,'Super Admin');
        INSERT INTO users VALUES (4,'primary-test',1,'Y')");
    unset($_COOKIE['SMRRecords']);
    session_id('');
    verifySession(complianceLogin(4, 0, ['username'=>'primary-test','role_id'=>1]), 'Primary sign-in');
    $_COOKIE['SMRRecords'] = session_id();
    verifySession(complianceSession(), 'Advance primary login');
    $_SESSION['until'] -= 12 * 3600;
    session_write_close();
    verifySession(vmhStaffInventory(0, $session, true) && $session['userId'] === 4 && $session['until'] > time() + 364 * 86400, 'Renew primary staff session');
    verifySession(vmhStaffInventory(7), 'Primary staff permissions');
    $db->exec("UPDATE users SET is_active='N'");
    verifySession(!vmhStaffInventory(0, $session, true) && empty($session['unavailable']), 'Disabled primary staff');
    if (complianceSession()) session_destroy();
}
echo "PASS rolling login, account rechecks, permissions, expiry, logout and vendor isolation\n";
