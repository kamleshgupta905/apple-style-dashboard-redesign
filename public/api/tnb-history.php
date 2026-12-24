<?php
declare(strict_types=1);

// Keep only supplier survey numbers and observation times. No URLs or credentials.
function tnbChange(?array $previous, array $current): ?array {
    sort($current, SORT_STRING);
    if ($previous === $current) return null;
    return [
        'active' => $current,
        'added' => $previous === null ? [] : array_values(array_diff($current, $previous)),
        'removed' => array_values(array_diff($previous ?? [], $current)),
    ];
}

function tnbRecord(array $ids, int $checked): bool {
    try {
        $db = getDbConnection();
        if (!$db) return false;
        $latest = 'SELECT id, active_ids FROM smr_tnb_inventory_events ORDER BY id DESC LIMIT 1';
        try {
            $last = $db->query($latest)->fetch();
        } catch (PDOException $e) {
            if ($e->getCode() !== '42S02') throw $e;
            $db->exec("CREATE TABLE IF NOT EXISTS smr_tnb_inventory_events (
                id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                previous_id BIGINT UNSIGNED NOT NULL UNIQUE,
                observed_at BIGINT UNSIGNED NOT NULL,
                active_ids MEDIUMTEXT NOT NULL,
                added_ids MEDIUMTEXT NOT NULL,
                removed_ids MEDIUMTEXT NOT NULL
            ) ENGINE=InnoDB");
            $last = $db->query($latest)->fetch();
        }
        $prior = $last ? json_decode($last['active_ids'], true, 512, JSON_THROW_ON_ERROR) : null;
        $change = tnbChange($prior, $ids);
        if ($change) {
            $stmt = $db->prepare('INSERT INTO smr_tnb_inventory_events
                (previous_id, observed_at, active_ids, added_ids, removed_ids) VALUES (?, ?, ?, ?, ?)');
            $stmt->execute([$last['id'] ?? 0, $checked, json_encode($change['active']),
                json_encode($change['added']), json_encode($change['removed'])]);
        }
        return true;
    } catch (Throwable $e) {
        error_log('TNB inventory history write failed, code ' . $e->getCode());
        return false;
    }
}

// Only the CLI worker writes this row. An open dashboard must not hide a stopped cron job.
function tnbHeartbeat(int $checked): bool {
    try {
        $db = getDbConnection();
        if (!$db) return false;
        $select = 'SELECT checked FROM smr_tnb_monitor WHERE id = 1';
        try {
            $prior = $db->query($select)->fetchColumn();
        } catch (PDOException $e) {
            if ($e->getCode() !== '42S02') throw $e;
            $db->exec('CREATE TABLE IF NOT EXISTS smr_tnb_monitor (
                id TINYINT PRIMARY KEY, checked BIGINT NOT NULL, checks BIGINT NOT NULL,
                gap_start BIGINT NULL, gap_end BIGINT NULL
            ) ENGINE=InnoDB');
            $prior = $db->query($select)->fetchColumn();
        }
        if ($prior === false) {
            return $db->prepare('INSERT INTO smr_tnb_monitor (id, checked, checks) VALUES (1, ?, 1)')->execute([$checked]);
        }
        if ($checked <= (int)$prior) return true;
        $gap = $checked - (int)$prior > 45;
        $stmt = $db->prepare('UPDATE smr_tnb_monitor SET checked = ?, checks = checks + 1'
            . ($gap ? ', gap_start = ?, gap_end = ?' : '') . ' WHERE id = 1');
        return $stmt->execute($gap ? [$checked, $prior, $checked] : [$checked]);
    } catch (Throwable $e) {
        error_log('TNB monitor write failed, code ' . $e->getCode());
        return false;
    }
}

function tnbMonitorStatus(): ?array {
    try {
        $row = getDbConnection()->query('SELECT checked, checks, gap_start, gap_end FROM smr_tnb_monitor WHERE id = 1')->fetch(PDO::FETCH_ASSOC);
        if (!$row) return null;
        return ['checked' => (int)$row['checked'], 'checks' => (int)$row['checks'],
            'delayed' => time() - (int)$row['checked'] > 45,
            'gapStart' => (int)$row['gap_start'], 'gapEnd' => (int)$row['gap_end']];
    } catch (Throwable $e) {
        return null;
    }
}

function tnbHistory(int $before): ?array {
    try {
        $db = getDbConnection();
        if (!$db) return null;
        $stmt = $db->prepare('SELECT * FROM smr_tnb_inventory_events '
            . ($before ? 'WHERE id < ? ' : '') . 'ORDER BY id DESC LIMIT 21');
        $stmt->execute($before ? [$before] : []);
        $events = [];
        while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
            if (count($events) === 20) return ['events' => $events, 'more' => true];
            $events[] = [
                'id' => (int)$row['id'], 'time' => (int)$row['observed_at'],
                'initial' => (int)$row['previous_id'] === 0,
                'count' => count(json_decode($row['active_ids'], true, 512, JSON_THROW_ON_ERROR)),
                'added' => json_decode($row['added_ids'], true, 512, JSON_THROW_ON_ERROR),
                'removed' => json_decode($row['removed_ids'], true, 512, JSON_THROW_ON_ERROR),
            ];
        }
        return ['events' => $events, 'more' => false];
    } catch (Throwable $e) {
        return null;
    }
}
