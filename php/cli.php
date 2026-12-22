<?php
declare(strict_types=1);
namespace OpenMarks;

// Upkeep, run on the server: php cli.php backup | adopt
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/start.php';
$data = getenv('DATA_DIR') ?: __DIR__ . '/data';
const KEEP_BACKUPS = 7;

switch ($argv[1] ?? '') {
    case 'backup':
        // Copies the live database safely, and keeps the most recent few.
        $dir = "$data/backups";
        if (!is_dir($dir)) mkdir($dir, 0700, true);
        $file = "$dir/openmarks-" . gmdate('Y-m-d\THis') . '.db';
        run(connect("$data/openmarks.db"), 'VACUUM INTO ?', [$file]);
        chmod($file, 0600);
        foreach (array_slice(array_reverse(glob("$dir/openmarks-*.db")), KEEP_BACKUPS) as $old) unlink($old);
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
    default:
        fwrite(STDERR, "Usage: php cli.php backup | adopt\n");
        exit(1);
}
