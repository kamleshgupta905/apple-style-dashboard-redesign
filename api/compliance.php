<?php
declare(strict_types=1);

const SMR_ITEMS = ['esomar','iso27001','gdpr','soc2','mrs','insights','hipaa','ccpa','dpdp'];

function complianceReply(int $code, array $payload): never {
    http_response_code($code);
    echo json_encode($payload);
    exit;
}

// The browser keeps a renewable cookie. There is no deadline measured from login.
const SMR_SESSION_SECONDS = 365 * 86400;
const SMR_SESSION_CHECK = 15 * 60;

function smrSessionDirectories(): array {
    $suffix = '/smr-records-' . substr(hash('sha256', __DIR__), 0, 24);
    $dirs = [];
    // Prefer the host's private config directory outside the public site. Keep
    // reading active sessions in the previous pool during the upgrade.
    if (function_exists('smrPrivateConfigDir') && ($private = smrPrivateConfigDir())) {
        $dirs[] = $private . $suffix;
    }
    $dirs[] = sys_get_temp_dir() . $suffix;
    return $dirs;
}

function smrSessionCookie(string $id, int $expires): bool {
    return setcookie('SMRRecords', $id, [
        'expires' => $expires, 'path' => '/api/', 'secure' => true,
        'httponly' => true, 'samesite' => 'Strict',
    ]);
}

function smrRenewSession(): bool {
    // Only called while holding the lock on an authenticated, unexpired session.
    $now = time();
    if (($_SESSION['until'] ?? 0) <= $now) return false;
    $until = $now + SMR_SESSION_SECONDS;
    if (!smrSessionCookie(session_id(), $until)) return false;
    $_SESSION['until'] = $until;
    return true;
}

function complianceSession(bool $login = false, ?bool &$unavailable = null): bool {
    $id = $_COOKIE['SMRRecords'] ?? '';
    if (!$login && (!is_string($id) || !preg_match('/^[a-zA-Z0-9,-]{16,128}$/D', $id))) return false;
    session_name('SMRRecords');
    $options = [
        'use_strict_mode' => 1, 'use_cookies' => 1, 'use_only_cookies' => 1, 'cookie_httponly' => 1,
        'cookie_secure' => 1, 'cookie_samesite' => 'Strict', 'cookie_path' => '/api/',
        'gc_maxlifetime' => SMR_SESSION_SECONDS, 'cookie_lifetime' => SMR_SESSION_SECONDS,
    ];
    // Keep these records out of the shared pool cleaned by other PHP applications.
    if (session_module_name() === 'files') {
        $dirs = smrSessionDirectories();
        foreach ($dirs as $dir) {
            if (is_string($id) && preg_match('/^[a-zA-Z0-9,-]{16,128}$/D', $id)
                && is_file($dir . '/sess_' . $id) && !is_link($dir)) {
                $options['save_path'] = $dir;
                break;
            }
        }
        if ($login && !isset($options['save_path'])) {
            foreach ($dirs as $dir) {
                if ((is_dir($dir) || @mkdir($dir, 0700) || is_dir($dir)) && !is_link($dir) && is_writable($dir)) {
                    $options['save_path'] = $dir;
                    break;
                }
            }
        }
        if (isset($options['save_path'])) {
            $options['gc_probability'] = 1;
            $options['gc_divisor'] = 100;
        }
    }
    if (!$login) {
        // An expired, in-flight read should never replace a newer login cookie.
        session_id($id);
        $options['use_cookies'] = 0;
    }
    if (!session_start($options)) {
        $unavailable = true;
        return false;
    }
    if (!$login && !hash_equals($id, session_id())) {
        session_destroy();
        return false;
    }
    return true;
}

function smrSetSessionPermissions(array $account): void {
    $permissions = array_map('intval', (array)($account['menu_permissions'] ?? $account['permissions'] ?? []));
    $admin = !$permissions && in_array((int)($account['role_id'] ?? 0), [1, 4], true);
    foreach ([6 => 603, 7 => 704, 8 => 803, 10 => 1003] as $module => $action) {
        $edit = $account['granular_permissions'][$module]['edit'] ?? 1;
        $_SESSION['manage'][$module] = $admin || ($edit && in_array($action, $permissions, true))
            || ($edit && in_array($module, $permissions, true)
                && !array_filter($permissions, fn($id) => intdiv($id, 100) === $module));
    }
}

function complianceLogin(int $userId, int $secondaryStaffId = 0, array $account = []): bool {
    if (!complianceSession(true)) return false;
    if (!session_regenerate_id(true)) {
        session_abort();
        return false;
    }
    $_SESSION = $userId ? ['uid' => $userId, 'until' => time() + SMR_SESSION_SECONDS] : [];
    if ($secondaryStaffId > 0) {
        $_SESSION = ['inventory_staff' => $secondaryStaffId, 'until' => time() + SMR_SESSION_SECONDS];
    }
    if ($_SESSION && $account) {
        $_SESSION['account'] = (string)($account['username'] ?? '');
        smrSetSessionPermissions($account);
        $_SESSION['checked'] = time();
    }
    return session_write_close();
}

function complianceAllowed(PDO $db, int $uid, string $scope): bool {
    $stmt = $db->prepare("SELECT u.username, u.role_id FROM users u WHERE u.id=? AND (u.is_active='Y' OR u.is_active IS NULL)");
    $stmt->execute([$uid]);
    $user = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$user || (int)$user['role_id'] === 8) return false;
    if (strtolower($user['username']) === 'vmhgroup') return true;
    $stmt = $db->prepare('SELECT menu_id FROM menu_permissions WHERE user_id=?');
    $stmt->execute([$uid]);
    $ids = array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
    $admin = (int)$user['role_id'] === 1;
    if ($scope === 'company' || !$ids) return $admin;
    $base = $scope === 'vendor' ? 800 : 600;
    if (in_array($base + 6, $ids, true)) return true;
    return $admin && in_array(intdiv($base, 100), $ids, true) && !array_intersect(range($base+1, $base+7), $ids);
}

function recordDate($value): ?string {
    if ($value === '' || $value === null) return null;
    if (!is_string($value) || !preg_match('/^[1-9]\d{3}-\d{2}-\d{2}$/D', $value)
        || DateTimeImmutable::createFromFormat('!Y-m-d', $value)?->format('Y-m-d') !== $value) {
        throw new InvalidArgumentException('Check the dates and try again.');
    }
    return $value;
}

function saveRecords(PDO $db, string $scope, int $owner, int $uid, array $changes): void {
    if (!$changes || array_diff(array_keys($changes), SMR_ITEMS) || array_diff(array_keys($_FILES), array_keys($changes))) {
        throw new InvalidArgumentException('Check your entries and file sizes.');
    }
    $db->beginTransaction();
    foreach ($changes as $item => $row) {
        $status = $row['status'] ?? '';
        if (!is_array($row) || !in_array($status, ['', 'verified','pending','expired','unavailable','na'], true)) {
            throw new InvalidArgumentException('Choose a valid status.');
        }
        $verified = recordDate($row['verified'] ?? null);
        $expiry = recordDate($row['expiry'] ?? null);
        $review = recordDate($row['review'] ?? null);
        if (($status === 'verified' && !$verified) || ($verified && ($verified > gmdate('Y-m-d', time()+50400)
            || ($expiry && $expiry < $verified) || ($review && $review < $verified)))) {
            throw new InvalidArgumentException('Check the verification, expiry and review dates.');
        }
        $fields = ['status','verified_on','expires_on','review_on','required_by_client','updated_by'];
        $values = [$status, $verified, $expiry, $review, (int)($scope === 'client' && !empty($row['required'])), $uid];
        if (isset($_FILES[$item])) {
            $f = $_FILES[$item];
            if ($f['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($f['tmp_name']) || $f['size'] > 2097152) {
                throw new InvalidArgumentException('Choose a PDF, PNG or JPEG up to 2 MB.');
            }
            $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']);
            if (!in_array($mime, ['application/pdf','image/png','image/jpeg'], true)) {
                throw new InvalidArgumentException('Choose a PDF, PNG or JPEG.');
            }
            $fields[] = 'mime';
            $fields[] = 'document';
            $values[] = $mime;
            $values[] = file_get_contents($f['tmp_name']);
        }
        $rev = (int)($row['revision'] ?? 0);
        array_push($values, $scope, $owner, $item);
        if ($rev === 0) {
            $columns = implode(',', $fields);
            $marks = implode(',', array_fill(0, count($values), '?'));
            $stmt = $db->prepare("INSERT INTO smr_compliance ($columns,scope,owner_id,item) VALUES ($marks)");
        } else {
            $sets = implode('=?,', $fields) . '=?';
            $stmt = $db->prepare("UPDATE smr_compliance SET $sets,revision=revision+1 WHERE scope=? AND owner_id=? AND item=? AND revision=?");
            $values[] = $rev;
        }
        $stmt->execute($values);
        if ($stmt->rowCount() !== 1) throw new RuntimeException('conflict');
    }
    $db->commit();
}

function handleCompliance(string $method): never {
    header('Cache-Control: private, no-store');
    header('X-Content-Type-Options: nosniff');
    if (!complianceSession()) complianceReply(401, ['message' => 'Please sign in again.']);
    if (empty($_SESSION['uid']) && !($method === 'POST' && isset($_GET['logout']) && !empty($_SESSION['inventory_staff']))) {
        complianceReply(401, ['message' => 'Sign out and sign back in to access documents.']);
    }
    if (($_SESSION['until'] ?? 0) <= time()
        || (string)($_SESSION['uid'] ?? $_SESSION['inventory_staff']) !== ($_SERVER['HTTP_X_SMR_USER'] ?? '')) {
        complianceReply(401, ['message' => 'Sign out and sign back in to access documents.']);
    }
    $uid = (int)($_SESSION['uid'] ?? 0);
    if ($method === 'POST' && isset($_GET['logout'])) {
        $_SESSION = [];
        session_destroy();
        smrSessionCookie('', 1);
        complianceReply(200, ['ok' => true]);
    }
    session_write_close();
    $scope = $_GET['scope'] ?? '';
    $owner = filter_var($_GET['id'] ?? null, FILTER_VALIDATE_INT);
    if (!in_array($scope, ['vendor','client','company'], true) || $owner < 1 || ($scope === 'company' && $owner !== 1)) {
        complianceReply(400, ['message' => 'Choose a valid profile.']);
    }
    $db = getDbConnection();
    try {
        if (!$db) throw new RuntimeException();
        if (!complianceAllowed($db, $uid, $scope)) complianceReply(403, ['message' => 'You don’t have access to these records.']);
        if ($method === 'GET' && isset($_GET['access'])) complianceReply(200, []);
        if ($method === 'GET' && $scope === 'vendor' && isset($_GET['summary'])) {
            $stmt = $db->prepare('SELECT owner_id, item, status, expires_on AS expiry, review_on AS review FROM smr_compliance WHERE scope=?');
            $stmt->execute([$scope]);
            complianceReply(200, $stmt->fetchAll(PDO::FETCH_ASSOC));
        }
        if ($method === 'GET' && isset($_GET['file'])) {
            $item = $_GET['file'];
            if (!in_array($item, SMR_ITEMS, true)) complianceReply(400, ['message' => 'Unknown document.']);
            $stmt = $db->prepare('SELECT mime,document FROM smr_compliance WHERE scope=? AND owner_id=? AND item=? AND mime IS NOT NULL');
            $stmt->execute([$scope, $owner, $item]);
            $file = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$file) complianceReply(404, ['message' => 'No document found.']);
            header('Content-Type: ' . $file['mime']);
            header('Content-Disposition: attachment');
            echo $file['document'];
            exit;
        }
        if ($method === 'POST') {
            saveRecords($db, $scope, $owner, $uid, json_decode($_POST['changes'] ?? '', true) ?: []);
        } elseif ($method !== 'GET') {
            complianceReply(405, ['message' => 'Unsupported request.']);
        }
        $stmt = $db->prepare('SELECT item, status, verified_on AS verified, expires_on AS expiry, review_on AS review,
            required_by_client AS required, mime, revision FROM smr_compliance WHERE scope=? AND owner_id=?');
        $stmt->execute([$scope, $owner]);
        complianceReply(200, $stmt->fetchAll(PDO::FETCH_ASSOC));
    } catch (Throwable $e) {
        if ($db && $db->inTransaction()) $db->rollBack();
        if ($e instanceof InvalidArgumentException) complianceReply(422, ['message' => $e->getMessage()]);
        if ($e->getMessage() === 'conflict' || $e->getCode() === '23000') {
            complianceReply(409, ['message' => 'Someone else updated this profile. Reopen it before saving.']);
        }
        complianceReply(503, ['message' => 'Couldn’t access the records. Please try again.']);
    }
}
