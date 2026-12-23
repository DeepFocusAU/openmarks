<?php
declare(strict_types=1);
namespace OpenMarks;

/** Reads and writes GPX, KML and KMZ. The files are the same as those from server/exchange.ts. */
final class Exchange
{
    private const NS = 'https://openmarks.app/ns/1';
    // Garmin symbol names, which most chart plotters recognise.
    private const GPX_SYMBOL = ['dive site' => 'Diver Down Flag 1', 'reef' => 'Fishing Area', 'wreck' => 'Shipwreck', 'spear' => 'Fishing Hot Spot Facility', 'other' => 'Waypoint'];
    /** KML colours are written alpha, blue, green, red. */
    private const KML_COLOR = ['dive site' => 'ff3b2fd6', 'reef' => 'ff4f8a1f', 'wreck' => 'ff4a3a2b', 'spear' => 'ff0a7be0', 'other' => 'ff8a7a6b'];
    private const EXTENSION = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp'];
    private const MAX_XML = 50 << 20;
    private const MAX_UNZIPPED = 500 << 20;

    // XML 1.0 forbids most control characters even when escaped.
    private static function esc(string $s): string
    {
        return strtr(preg_replace('/[^\t\n\r\x{20}-\x{D7FF}\x{E000}-\x{FFFD}\x{10000}-\x{10FFFF}]/u', '', $s) ?? '', ['&' => '&amp;', '<' => '&lt;', '>' => '&gt;', '"' => '&quot;', "'" => '&apos;']);
    }
    /** Most of these have no standard field, so they are also spelled out in the description. */
    private static function fullDescription(array $m): string
    {
        $facts = ["Type: {$m['type']}", ...($m['depth'] !== null ? ['Depth: ' . self::plain($m['depth']) . ' m'] : []), ...($m['origin'] !== '' ? ["Origin: {$m['origin']}"] : []),
            'Confirmed: ' . ($m['confirmed'] ? 'yes' : 'no'), ...array_map(fn($d) => "{$d['name']}: {$d['value']}", $m['extra']), ...$m['links']];
        return implode("\n\n", array_filter([$m['description'], $m['notes'], implode("\n", $facts)], fn($s) => $s !== ''));
    }
    private static function plain(float $v): string
    {
        return $v == 0 ? '0' : json($v); // not -0
    }
    private static function fixed(float $v): string
    {
        return number_format($v, 7, '.', '');
    }

    public static function gpx(string $title, array $marks): string
    {
        $out = [];
        foreach ($marks as $m) $out[] = '  <wpt lat="' . self::fixed($m['lat']) . '" lon="' . self::fixed($m['lng']) . '">
' . ($m['depth'] === null ? '' : '    <ele>' . self::plain(-$m['depth']) . "</ele>\n") . '    <time>' . self::esc($m['createdAt']) . '</time>
    <name>' . self::esc($m['name']) . '</name>
    <desc>' . self::esc(self::fullDescription($m)) . '</desc>
' . implode('', array_map(fn($l) => '    <link href="' . self::esc($l) . "\"/>\n", $m['links'])) . '    <sym>' . self::GPX_SYMBOL[$m['type']] . '</sym>
    <type>' . self::esc($m['type']) . '</type>
    <extensions>
      <om:mark>
        <om:description>' . self::esc($m['description']) . '</om:description>
        <om:origin>' . self::esc($m['origin']) . '</om:origin>
        <om:confirmed>' . ($m['confirmed'] ? 'true' : 'false') . '</om:confirmed>
        <om:notes>' . self::esc($m['notes']) . '</om:notes>
        <om:extra>' . self::esc(json($m['extra'])) . '</om:extra>
        <om:modified>' . self::esc($m['updatedAt']) . '</om:modified>
      </om:mark>
    </extensions>
  </wpt>';
        return '<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="OpenMarks" xmlns="http://www.topografix.com/GPX/1/1" xmlns:om="' . self::NS . '">
  <metadata><name>' . self::esc($title) . "</name></metadata>\n" . implode("\n", $out) . "\n</gpx>\n";
    }

    private static function photoPath(int $id, string $mime): string
    {
        return "files/photo-$id." . (self::EXTENSION[$mime] ?? 'jpg');
    }
    /** A copy to pass on without photos or web addresses, including any inside its text. */
    public static function withoutLinks(array $m): array
    {
        $plain = fn(string $s) => trimmed(preg_replace(['~\b(?:https?://|www\.)[^\s\x{A0}\x{FEFF}\p{Z}<>"\']+~iu', '/[ \t]+(?=[\n\r\x{2028}\x{2029}]|\z)/u', '/\n{3,}/'], ['', '', "\n\n"], $s));
        return [...$m, 'description' => $plain($m['description']), 'notes' => $plain($m['notes']), 'origin' => $plain($m['origin']), 'links' => [], 'photoIds' => [],
            'extra' => array_map(fn($d) => ['name' => $d['name'], 'value' => $plain($d['value'])], $m['extra'])];
    }

    /** KML writes colours as alpha, blue, green, red. */
    private static function kmlColor(string $hex): string
    {
        return 'ff' . substr($hex, 5, 2) . substr($hex, 3, 2) . substr($hex, 1, 2);
    }
    /** The card Google Earth opens for a mark. Styles are inline, because it ignores style sheets. */
    private static function card(array $m, array $photos): string
    {
        $lines = fn(string $s) => str_replace("\n", '<br/>', self::esc($s));
        $row = fn(string $name, string $value) => '<tr><td style="color:#9fb6c6;padding:2px 12px 2px 0;vertical-align:top">' . self::esc($name) . '</td><td style="padding:2px 0">' . $value . '</td></tr>';
        $utm = Positions::utm($m['lat'], $m['lng']);
        $rows = [
            $row('Position', self::esc(Positions::ddm($m['lat'], $m['lng']))), $utm !== '' ? $row('UTM', $utm) : '',
            $m['depth'] === null ? '' : $row('Depth', self::plain($m['depth']) . ' m'), $row('Type', self::esc($m['type'])), $row('Confirmed', $m['confirmed'] ? 'Yes' : 'No'),
            $m['origin'] !== '' ? $row('Origin', self::esc($m['origin'])) : '', ...array_map(fn($d) => $row($d['name'], $lines($d['value'])), $m['extra']),
            ...array_map(fn($l) => $row('Link', '<a style="color:#8fd0ff" href="' . self::esc($l) . '">' . self::esc($l) . '</a>'), $m['links']),
        ];
        return '<div style="width:360px;background:#0e2a3f;color:#fff;font-family:Arial,sans-serif;font-size:14px;line-height:1.45;padding:14px">'
            . implode('', array_map(fn($src) => '<img src="' . $src . '" width="360" style="margin-bottom:10px"/>', $photos))
            . ($m['description'] !== '' ? '<p style="margin:0 0 10px">' . $lines($m['description']) . '</p>' : '')
            . ($m['notes'] !== '' ? '<p style="margin:0 0 10px;padding:8px 10px;background:#1d4562"><b>Notes</b><br/>' . $lines($m['notes']) . '</p>' : '')
            . '<table style="color:#fff;font-size:14px">' . implode('', $rows) . '</table></div>';
    }

    /** `$collections` gives the collections a mark is in, so that importing the file again can restore them. The first is the folder it goes in. `$mime` is given for a KMZ, whose photos are inside. */
    public static function kml(string $title, array $marks, callable $collections, ?callable $mime = null): string
    {
        $data = fn(string $name, string $value) => "          <Data name=\"$name\"><value>" . self::esc($value) . "</value></Data>\n";
        $styles = $folders = [];
        foreach ($marks as $m) {
            $inside = $collections($m);
            $first = fn(string $field) => array_values(array_filter(array_column($inside, $field)))[0] ?? null;
            [$pin, $label] = [$first('color'), $first('labelColor')];
            $color = $pin ? self::kmlColor($pin) : self::KML_COLOR[$m['type']];
            $style = "pin-$color" . ($label ? '-' . self::kmlColor($label) : '');
            $styles[$style] = "    <Style id=\"$style\">
      <IconStyle><color>$color</color><scale>1.1</scale><Icon><href>https://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon><hotSpot x=\"0.5\" y=\"0\" xunits=\"fraction\" yunits=\"fraction\"/></IconStyle>" . ($label ? '
      <LabelStyle><color>' . self::kmlColor($label) . '</color></LabelStyle>' : '') . '
      <BalloonStyle><bgColor>ff3f2a0e</bgColor><textColor>ffffffff</textColor><text><![CDATA[<h2 style="color:#fff;font-family:Arial,sans-serif;margin:14px 14px 0">$[name]</h2>$[description]]]></text></BalloonStyle>
    </Style>';
            $photos = $mime ? array_map(fn($p) => self::photoPath($p, $mime($p)), $m['photoIds']) : [];
            $folders[$inside[0]['name'] ?? 'Unsorted'][] = '      <Placemark>
        <name>' . self::esc($m['name']) . '</name>
        <description>' . self::esc(self::card($m, $photos)) . '</description>
        <TimeStamp><when>' . self::esc($m['createdAt']) . "</when></TimeStamp>
        <styleUrl>#$style</styleUrl>
        <ExtendedData>
" . $data('om:type', $m['type']) . $data('om:description', $m['description']) . $data('om:origin', $m['origin']) . $data('om:confirmed', $m['confirmed'] ? 'true' : 'false')
                . $data('om:depth', $m['depth'] === null ? '' : self::plain($m['depth'])) . $data('om:notes', $m['notes']) . $data('om:links', json($m['links'])) . $data('om:extra', json($m['extra']))
                . $data('om:modified', $m['updatedAt']) . $data('om:collections', json(array_column($inside, 'name'))) . '        </ExtendedData>
        <Point><coordinates>' . self::fixed($m['lng']) . ',' . self::fixed($m['lat']) . '</coordinates></Point>
      </Placemark>';
        }
        // A folder named with digits alone comes back from the array as a number.
        $written = array_map(fn($name, $places) => '    <Folder>
      <name>' . self::esc((string) $name) . "</name>\n" . implode("\n", $places) . "\n    </Folder>", array_keys($folders), $folders);
        return '<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>' . self::esc($title) . "</name>\n" . implode("\n", $styles) . "\n" . implode("\n", $written) . "\n  </Document>\n</kml>\n";
    }
    /** Like KML, with each mark's photos packed inside the file. Returns the path of a temporary file. */
    public static function kmz(string $title, array $marks, callable $collections, callable $mime, callable $photo): string
    {
        $path = tempnam(sys_get_temp_dir(), 'om');
        $zip = new \ZipArchive();
        $zip->open($path, \ZipArchive::OVERWRITE);
        $zip->addFromString('doc.kml', self::kml($title, $marks, $collections, $mime));
        $n = 0;
        foreach ($marks as $m) foreach ($m['photoIds'] as $id) {
            $name = self::photoPath($id, $mime($id));
            $zip->addFromString($name, $photo($id));
            $zip->setCompressionName($name, \ZipArchive::CM_STORE);
            // Photos wait in memory until the file is closed, so a big library is written in parts.
            if (++$n % 40 === 0) {
                $zip->close();
                $zip->open($path);
            }
        }
        $zip->close();
        return $path;
    }

    /** @return array{text: string, zip: ?\ZipArchive, names: string[]} */
    private static function openKmz(string $path): array
    {
        $zip = new \ZipArchive();
        if ($zip->open($path, \ZipArchive::RDONLY) !== true) throw new HttpError(400, "That KMZ file couldn't be opened.");
        $total = 0;
        $names = $kml = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $s = $zip->statIndex($i);
            $isKml = (bool) preg_match('/\.kml$/i', $s['name']);
            if (!$isKml && !preg_match('/\.(jpe?g|png|webp|gif)$/i', $s['name'])) continue;
            $total += $s['size'];
            if ($total > self::MAX_UNZIPPED || ($isKml && $s['size'] > self::MAX_XML)) throw new HttpError(413, 'That file is too large to import.');
            $names[] = $s['name'];
            if ($isKml) $kml[] = $s['name'];
        }
        usort($kml, fn($a, $b) => substr_count($a, '/') <=> substr_count($b, '/'));
        if (!$kml) throw new HttpError(400, 'That KMZ file has no placemarks file inside it.');
        $text = $zip->getFromName($kml[0]);
        if ($text === false) throw new HttpError(400, "That KMZ file couldn't be opened.");
        return ['text' => $text, 'zip' => $zip, 'names' => $names];
    }

    private static function kids(\DOMElement $el, string $name): array
    {
        $out = [];
        foreach ($el->childNodes as $n) if ($n instanceof \DOMElement && $n->localName === $name) $out[] = $n;
        return $out;
    }
    private static function childText(\DOMElement $el, string $name): string
    {
        return trimmed((self::kids($el, $name)[0] ?? null)?->textContent ?? '');
    }
    private static function base(string $path): string
    {
        return mb_strtolower(preg_replace('~^.*[\\\\/]~s', '', $path));
    }
    private static function guessType(string ...$hints): ?string
    {
        foreach ($hints as $h) if (in_array(mb_strtolower(trimmed($h)), MARK_TYPES, true)) return mb_strtolower(trimmed($h));
        $s = mb_strtolower(implode(' ', $hints));
        foreach (['wreck' => '/wreck/', 'spear' => '/spear/', 'dive site' => '/\bdiv(e|er|ing)\b|scuba/', 'reef' => '/reef|bommie|bombora/'] as $type => $p) if (preg_match($p, $s)) return $type;
        return null;
    }
    private static function htmlToText(string $s): string
    {
        $s = preg_replace('/<br\s*\/?>\s*|<\/(p|div|tr|li)>\s*/i', "\n", $s);
        $s = preg_replace('/<[a-z\/!][^>]*>/i', '', $s);
        $s = preg_replace_callback('/&(amp|lt|gt|quot|apos|nbsp);/', fn($m) => ['amp' => '&', 'lt' => '<', 'gt' => '>', 'quot' => '"', 'apos' => "'", 'nbsp' => ' '][$m[1]], $s);
        $s = preg_replace_callback('/&#(\d{1,6});/', fn($m) => mb_chr((int) $m[1], 'UTF-8') ?: '', $s);
        return trimmed(preg_replace(['/[ \t]+\n/', '/\n{3,}/'], ["\n", "\n\n"], $s));
    }
    private static function date(string $s): ?string
    {
        $ms = parseDate($s);
        return $ms === null ? null : iso($ms);
    }
    /** Depth as OpenMarks writes it: metres, or blank for none. */
    private static function metres(string $s): ?float
    {
        return is_numeric($s) && abs((float) $s) <= 9000 ? (float) $s : null;
    }
    private static function gpxDepth(string $ele, bool $ours): ?float
    {
        $up = is_numeric($ele) ? (float) $ele : 0.0;
        // Only depths below the surface: other apps write the height of the land, or of the receiver.
        return $up < 0 || ($ours && $ele !== '') ? self::metres((string) -$up) : null;
    }
    /** @return string[] */
    private static function webLinks(mixed $all): array
    {
        $ok = array_filter(is_array($all) ? $all : [], fn($l) => is_string($l) && units($l) <= 2000 && preg_match('~^https?://[^\s/]+\S*$~iD', $l) && isWebLink($l));
        return array_slice(array_values($ok), 0, 50);
    }
    /** @return array{name: string, value: string}[] */
    private static function details(string $json): array
    {
        $all = json_decode($json, true);
        $ok = array_filter(is_array($all) ? $all : [], fn($d) => is_array($d) && is_string($d['name'] ?? null) && trimmed($d['name']) !== '' && is_string($d['value'] ?? null));
        return array_map(fn($d) => ['name' => mb_substr(trimmed($d['name']), 0, 100), 'value' => mb_substr(trimmed($d['value']), 0, 2000)], array_slice(array_values($ok), 0, 100));
    }
    private static function number(string $s): float
    {
        return preg_match('/^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i', $s, $m) ? (float) $m[0] : NAN;
    }

    /**
     * Reads waypoints and point placemarks from a file on disk. Tracks, routes and shapes are counted as ignored.
     * Each mark's photos are functions that read one when it's needed.
     */
    public static function parse(string $path): array
    {
        $start = (string) file_get_contents($path, false, null, 0, 2);
        $kmz = $start === 'PK' ? self::openKmz($path) : null;
        if (!$kmz && filesize($path) > self::MAX_XML) throw new HttpError(413, 'That file is too large to import.');
        $text = $kmz ? $kmz['text'] : (string) file_get_contents($path);
        if ($start === "\xFF\xFE") $text = preg_replace('/(<\?xml[^>]*encoding=["\'])[^"\']+/i', '$1UTF-8', mb_convert_encoding(substr($text, 2), 'UTF-8', 'UTF-16LE'));
        $bad = new HttpError(400, "That file isn't a GPX, KML or KMZ file I can read.");
        // Neither format needs a DTD, and refusing one rules out entity-expansion attacks. A null byte would hide one in another encoding.
        if (preg_match('/<!DOCTYPE|<!ENTITY|\x00/i', $text)) throw $bad;
        $doc = new \DOMDocument();
        $quiet = libxml_use_internal_errors(true);
        $ok = $doc->loadXML(mb_check_encoding($text, 'UTF-8') || preg_match('/^\s*<\?xml[^>]*encoding=/i', $text) ? $text : mb_scrub($text, 'UTF-8'), LIBXML_NONET | LIBXML_PARSEHUGE | LIBXML_COMPACT);
        libxml_clear_errors();
        libxml_use_internal_errors($quiet);
        $root = $doc->documentElement;
        if (!$ok || !$root || $doc->doctype || !in_array($root->localName, ['gpx', 'kml'], true)) throw $bad;

        $marks = [];
        $ignored = 0;
        $add = function (array $m) use (&$marks, &$ignored) {
            if (is_nan($m['lat']) || is_nan($m['lng']) || abs($m['lat']) > 90 || abs($m['lng']) > 180) return $ignored++;
            $marks[] = [...$m, 'name' => mb_substr($m['name'] !== '' ? $m['name'] : 'Unnamed mark', 0, 200), 'description' => mb_substr($m['description'], 0, 10000), 'origin' => mb_substr($m['origin'], 0, 500), 'notes' => mb_substr($m['notes'], 0, 10000)];
        };
        if ($root->localName === 'gpx') {
            $ignored += count(self::kids($root, 'trk')) + count(self::kids($root, 'rte'));
            foreach (self::kids($root, 'wpt') as $w) {
                $ext = null;
                foreach (self::kids($w, 'extensions') as $e) foreach (self::kids($e, 'mark') as $m) if ($m->namespaceURI === self::NS) $ext ??= $m;
                $name = self::childText($w, 'name');
                $add([
                    'name' => $name, 'lat' => self::number($w->getAttribute('lat')), 'lng' => self::number($w->getAttribute('lon')),
                    'type' => self::guessType(self::childText($w, 'type'), self::childText($w, 'sym'), $name),
                    'description' => $ext ? self::childText($ext, 'description') : self::htmlToText(self::childText($w, 'desc') ?: self::childText($w, 'cmt')),
                    'origin' => $ext ? self::childText($ext, 'origin') : self::childText($w, 'src'),
                    'confirmed' => $ext ? self::childText($ext, 'confirmed') === 'true' : null, 'collections' => [], 'photos' => [],
                    'depth' => self::gpxDepth(self::childText($w, 'ele'), $ext !== null), 'notes' => $ext ? self::childText($ext, 'notes') : '',
                    'links' => self::webLinks(array_map(fn($l) => $l->getAttribute('href'), self::kids($w, 'link'))), 'extra' => $ext ? self::details(self::childText($ext, 'extra')) : [],
                    'createdAt' => self::date(self::childText($w, 'time')), 'updatedAt' => $ext ? self::date(self::childText($ext, 'modified')) : null,
                ]);
            }
            return ['marks' => $marks, 'ignored' => $ignored];
        }

        $img = '/<img[^>]+src\s*=\s*["\']([^"\']+)["\']/i';
        $files = array_flip($kmz['names'] ?? []);
        $byBase = [];
        foreach ($kmz['names'] ?? [] as $n) $byBase[self::base($n)] = $n;
        // A picture repeated on many marks is a letterhead, not a photo of the site.
        preg_match_all($img, $text, $all);
        $banners = array_filter(array_count_values(array_map(self::base(...), $all[1])), fn($n) => $n > 20);
        foreach (iterator_to_array($root->getElementsByTagNameNS('*', 'Placemark')) as $p) {
            $point = self::kids($p, 'Point')[0] ?? null;
            foreach (self::kids($p, 'MultiGeometry') as $g) $point ??= self::kids($g, 'Point')[0] ?? null;
            if (!$point) {
                $ignored++;
                continue;
            }
            $data = [];
            foreach ($p->getElementsByTagNameNS('*', 'Data') as $d) $data[$d->getAttribute('name')] = self::childText($d, 'value');
            $ours = isset($data['om:type']);
            [$lng, $lat] = [...explode(',', self::childText($point, 'coordinates')), '', ''];
            $name = self::childText($p, 'name');
            $html = self::childText($p, 'description');
            preg_match_all($img, $html, $srcs);
            $photos = [];
            foreach ($srcs[1] as $src) {
                $file = rawurldecode(preg_replace('~^\./~', '', $src));
                // Files edited by hand often drop the folder, so fall back to the bare file name.
                $found = isset($files[$file]) ? $file : (isset($files[$src]) ? $src : $byBase[self::base($file)] ?? null);
                if ($found !== null && !isset($banners[self::base($file)])) $photos[] = fn() => (string) $kmz['zip']->getFromName($found);
            }
            $names = json_decode($data['om:collections'] ?? '[]', true);
            $names = is_array($names) ? array_values(array_filter($names, fn($n) => is_string($n) && trimmed($n) !== '')) : [];
            $when = self::kids($p, 'TimeStamp')[0] ?? null;
            $add([
                'photos' => $photos, 'collections' => array_map(fn($n) => mb_substr(trimmed($n), 0, 100), $names),
                'name' => $name, 'lat' => self::number($lat), 'lng' => self::number($lng), 'type' => self::guessType($ours ? $data['om:type'] : $name),
                'description' => $ours ? $data['om:description'] ?? '' : self::htmlToText($html), 'origin' => $data['om:origin'] ?? '',
                'confirmed' => $ours ? ($data['om:confirmed'] ?? '') === 'true' : null,
                'depth' => self::metres($data['om:depth'] ?? ''), 'notes' => $data['om:notes'] ?? '', 'links' => self::webLinks(json_decode($data['om:links'] ?? '', true)), 'extra' => self::details($data['om:extra'] ?? ''),
                'createdAt' => $when ? self::date(self::childText($when, 'when')) : null, 'updatedAt' => self::date($data['om:modified'] ?? ''),
            ]);
        }
        return ['marks' => $marks, 'ignored' => $ignored];
    }
}
