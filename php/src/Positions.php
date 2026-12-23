<?php
declare(strict_types=1);
namespace OpenMarks;

/** Written positions. They are the same as those from shared/coords.ts and shared/utm.ts. */
final class Positions
{
    /** Degrees and decimal minutes. */
    public static function ddm(float $lat, float $lng): string
    {
        return self::coord($lat, 2, 'N', 'S') . ', ' . self::coord($lng, 3, 'E', 'W');
    }
    private static function coord(float $value, int $digits, string $up, string $down): string
    {
        // Works in whole thousandths of a minute, so rounding can never print 60.000'.
        $total = (int) floor(abs($value) * 60000 + 0.5);
        return sprintf("%0{$digits}d° %02d.%03d' %s", intdiv($total, 60000), intdiv($total % 60000, 1000), $total % 1000, $value < 0 ? $down : $up);
    }

    /** UTM on WGS84, by Krüger's series. Blank near the poles, where UTM isn't used. */
    public static function utm(float $lat, float $lng): string
    {
        if ($lat < -80 || $lat > 84) return '';
        $f = 1 / 298.257223563;
        $n = $f / (2 - $f);
        $e = sqrt($f * (2 - $f));
        $scale = 0.9996 * (6378137 / (1 + $n)) * (1 + $n ** 2 / 4 + $n ** 4 / 64);
        $alpha = [$n / 2 - (2 * $n ** 2) / 3 + (5 * $n ** 3) / 16, (13 * $n ** 2) / 48 - (3 * $n ** 3) / 5, (61 * $n ** 3) / 240];
        $zone = self::zone($lat, $lng);
        $l = deg2rad($lng - ($zone * 6 - 183));
        $s = sin(deg2rad($lat));
        $t = sinh(atanh($s) - $e * atanh($e * $s));
        $y = $xi = atan2($t, cos($l));
        $x = $eta = atanh(sin($l) / hypot(1, $t));
        foreach ($alpha as $i => $a) {
            $j = 2 * ($i + 1);
            $x += $a * cos($j * $xi) * sinh($j * $eta);
            $y += $a * sin($j * $xi) * cosh($j * $eta);
        }
        $band = 'CDEFGHJKLMNPQRSTUVWX'[min(19, (int) floor(($lat + 80) / 8))];
        return sprintf('%d%s %d E %d N', $zone, $band, floor(500000 + $scale * $x + 0.5), floor($scale * $y + ($lat < 0 ? 1e7 : 0) + 0.5));
    }
    private static function zone(float $lat, float $lng): int
    {
        // Norway and Svalbard have wider zones, so that each stays in one.
        if ($lat >= 56 && $lat < 64 && $lng >= 3 && $lng < 12) return 32;
        if ($lat >= 72 && $lng >= 0 && $lng < 42) return $lng < 9 ? 31 : ($lng < 21 ? 33 : ($lng < 33 ? 35 : 37));
        return min(60, (int) floor(($lng + 180) / 6) + 1);
    }
}
