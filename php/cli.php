<?php
declare(strict_types=1);
namespace OpenMarks;

// Upkeep, run on the server: php cli.php backup | adopt | tiles
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/start.php';
$data = getenv('DATA_DIR') ?: __DIR__ . '/data';
/** The last backup of each day is kept for this many days, so several made in one day don't push out the older ones. */
const KEEP_DAYS = 7;
const KEEP_RECENT = 3;

switch ($argv[1] ?? '') {
    case 'backup':
        // Copies the live database safely, and keeps the most recent few.
        $dir = "$data/backups";
        if (!is_dir($dir)) mkdir($dir, 0700, true);
        $file = "$dir/openmarks-" . gmdate('Y-m-d\THis') . '.db';
        run(connect("$data/openmarks.db"), 'VACUUM INTO ?', [$file]);
        chmod($file, 0600);
        $all = array_reverse(glob("$dir/openmarks-*.db"));
        $days = [];
        foreach ($all as $f) $days[substr(basename($f), 0, 20)] ??= $f;
        foreach (array_diff($all, array_slice($all, 0, KEEP_RECENT), array_slice($days, 0, KEEP_DAYS)) as $old) unlink($old);
        echo "Saved $file\n";
        break;
    case 'adopt':
        // Gets a library ready that came from the Node server, whose passwords can't be checked here. Phones stay signed in.
        $store = new Store("$data/openmarks.db");
        $store->db->exec('PRAGMA journal_mode = DELETE');
        $n = $store->db->exec("UPDATE users SET password_hash = '' WHERE password_hash LIKE 'scrypt$%'");
        $store->db->exec('DELETE FROM sessions');
        echo "The library is ready. $n " . ($n === 1 ? 'login needs' : 'logins need') . " to use Google, then set a new password in the account menu.\n";
        break;
    case 'tiles':
        // Prepares depth tiles ahead of time, so that nobody waits for them to be drawn. Safe to stop, and to run again.
        // The account's processor is shared with its other sites, so it works at the lowest priority, one tile at a time.
        @proc_nice(19);
        set_time_limit(0);
        $lock = fopen("$data/tiles.lock", 'c');
        if (!flock($lock, LOCK_EX | LOCK_NB)) exit("Already running.\n");
        $minutes = max(1, (int) ($argv[2] ?? 10));
        $layers = new Layers("$data/depth", "$data/cache");
        $r = $layers->prepare(max(0, min(24, (int) ($argv[3] ?? 13))), $minutes * 60);
        echo "Drew {$r['drawn']} tiles and made {$r['packed']} smaller. ", $r['done'] ? 'All done.' : 'More to do: run it again.', "\n";
        break;
    default:
        fwrite(STDERR, "Usage: php cli.php backup | adopt | tiles [minutes] [deepest zoom]\n");
        exit(1);
}
