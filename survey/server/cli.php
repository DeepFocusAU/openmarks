<?php
declare(strict_types=1);
namespace OpenSurvey;

use function OpenMarks\{connect, hashPassword, passwordProblem, run};

// Upkeep, run on the server: php cli.php login <username> <password> | backup
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/start.php';
$data = getenv('OPENSURVEY_DATA') ?: __DIR__ . '/data';
if (!is_dir($data)) mkdir($data, 0700, true);
const KEEP = 10;

switch ($argv[1] ?? '') {
    case 'login':
        // Makes the first login, or gives an existing one a new password. The first one made is the admin's.
        $records = new Records("$data/opensurvey.db");
        // OPENSURVEY_PASSWORD keeps the password out of the list of running programs.
        [$name, $password] = [$argv[2] ?? '', $argv[3] ?? (getenv('OPENSURVEY_PASSWORD') ?: '')];
        if ($name === '' || ($problem = passwordProblem($password))) exit(($problem ?? 'Give a username and a password.') . "\n");
        $user = $records->findUser($name);
        $user ? $records->setPassword($user['id'], hashPassword($password)) : $records->createUser($name, hashPassword($password));
        echo $user ? "The password for $name is changed.\n" : "The login $name is ready.\n";
        break;
    case 'backup':
        // Copies the records safely while they're in use. The survey files in data/surveys never change once loaded, and are not copied.
        $dir = "$data/backups";
        if (!is_dir($dir)) mkdir($dir, 0700, true);
        $file = "$dir/opensurvey-" . gmdate('Y-m-d\THis') . '.db';
        run(connect("$data/opensurvey.db"), 'VACUUM INTO ?', [$file]);
        chmod($file, 0600);
        foreach (array_slice(array_reverse(glob("$dir/opensurvey-*.db")), KEEP) as $old) unlink($old);
        echo "Saved $file\n";
        break;
    default:
        fwrite(STDERR, "Usage: php cli.php login <username> <password> | backup\n");
        exit(1);
}
