<?php
// A normal Assign action is insert-only. Only Edit allotment may change an existing row.
function vmhAssignmentKey(string $value): string {
    return strtolower(trim($value));
}

function vmhAssignmentExists(array $rows, string $vendor, string $project, string $ref): bool {
    $ids = [vmhAssignmentKey($project), vmhAssignmentKey($ref)];
    foreach ($rows as $row) {
        if (vmhAssignmentKey((string)($row['vendor_id'] ?? '')) !== vmhAssignmentKey($vendor)) continue;
        if (in_array(vmhAssignmentKey((string)($row['project_id'] ?? '')), $ids, true)) return true;
        if (preg_match('~/project/([^/?]+)(?:[?]|$)~', $row['entry_link'] ?? '', $match)
            && vmhAssignmentKey(rawurldecode($match[1])) === $ids[1]) return true;
    }
    return false;
}

// Hold the pair lock across the existence checks and both inserts. Other pairs
// can proceed in parallel. The database unique constraint is a second guard.
function vmhCreateAssignment(PDO $db, array $row, string $ref, string $file): ?int {
    $pid = $row['project_id'];
    $vendor = $row['vendor_id'];
    $bucket = substr(hash('sha256', vmhAssignmentKey($vendor) . "\0" . vmhAssignmentKey($pid)), 0, 2);
    $lock = fopen(sys_get_temp_dir() . '/vmh-assign-' . $bucket . '.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('Lock unavailable');
    try {
        $check = $db->prepare('SELECT id FROM vendor_allotments WHERE LOWER(TRIM(vendor_id)) = ?
            AND LOWER(TRIM(project_id)) IN (?, ?) LIMIT 1');
        $check->execute([vmhAssignmentKey($vendor), vmhAssignmentKey($pid), vmhAssignmentKey($ref)]);
        if ($check->fetchColumn() !== false) return null;
        $local = vmhAssignmentMirror($file);
        if (vmhAssignmentExists($local, $vendor, $pid, $ref)) return null;

        $filter = str_replace(['\\', '%', '_', '*'], ['\\\\', '\\%', '\\_', '\\*'], $vendor);
        $query = 'smr_vendor_allotments?select=vendor_id,project_id,entry_link&vendor_id=ilike.' . rawurlencode($filter);
        for ($offset = 0; ; $offset += 500) {
            $result = vmhSupabaseReq('GET', $query . '&order=id.asc&limit=500&offset=' . $offset);
            if (!$result['ok'] || !is_array($result['data'])) throw new RuntimeException('Assignment check unavailable');
            if (vmhAssignmentExists($result['data'], $vendor, $pid, $ref)) return null;
            if (count($result['data']) < 500) break;
        }

        $db->beginTransaction();
        $insert = $db->prepare('INSERT INTO vendor_allotments
            (project_id, vendor_id, vendor_name, vendor_cpi, quota_limit, entry_link, status, complete_count)
            VALUES (:project_id, :vendor_id, :vendor_name, :vendor_cpi, :quota_limit, :entry_link, :status, :complete_count)');
        $insert->execute($row);
        $id = (int)$db->lastInsertId();
        $now = gmdate('c');
        $saved = vmhSupabaseReq('POST', 'smr_vendor_allotments', $row + ['created_at' => $now, 'updated_at' => $now], ['Prefer: return=minimal']);
        if (!$saved['ok']) {
            if (($saved['data']['code'] ?? '') === '23505') {
                $db->rollBack();
                return null;
            }
            throw new RuntimeException('Assignment save unavailable');
        }
        $db->commit();
        vmhAssignmentMirror($file, $row + ['id' => $id, 'created_at' => $now]);
        return $id;
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        if ($e instanceof PDOException && ($e->errorInfo[1] ?? 0) === 1062) return null;
        throw $e;
    } finally {
        fclose($lock);
    }
}

function vmhAssignmentError(int $status): never {
    http_response_code($status);
    echo json_encode(['success' => false, 'message' => match ($status) {
        409 => 'Already Assigned. The existing assignment was left unchanged.',
        403 => 'Sign in with survey assignment permission.',
        default => 'Could not verify or save the assignment. Refresh and retry.',
    }]);
    exit;
}

function vmhAssignmentMirror(string $file, ?array $row = null, bool $editing = false): array {
    $fh = fopen($file, 'c+');
    if (!$fh || !flock($fh, $row ? LOCK_EX : LOCK_SH)) throw new RuntimeException('Assignment mirror unavailable');
    try {
        $json = stream_get_contents($fh);
        $list = $json === '' ? [] : json_decode($json, true, 512, JSON_THROW_ON_ERROR);
        if (!is_array($list)) throw new RuntimeException('Assignment mirror unavailable');
        if (!$row) return $list;
        $found = false;
        foreach ($list as $i => $old) {
            if (vmhAssignmentKey((string)$old['project_id']) !== vmhAssignmentKey($row['project_id'])
                || vmhAssignmentKey((string)$old['vendor_id']) !== vmhAssignmentKey($row['vendor_id'])) continue;
            if (!$editing) return $list;
            unset($row['complete_count'], $row['created_at'], $row['id']);
            $list[$i] = $row + ['updated_at' => date('Y-m-d H:i:s')] + $old;
            $found = true;
            break;
        }
        if (!$found) $list[] = $row;
        $encoded = json_encode($list, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR);
        rewind($fh);
        if (fwrite($fh, $encoded) !== strlen($encoded) || !ftruncate($fh, strlen($encoded)) || !fflush($fh)) {
            throw new RuntimeException('Assignment mirror save failed');
        }
        return $list;
    } finally {
        fclose($fh);
    }
}
