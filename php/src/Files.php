<?php
declare(strict_types=1);
namespace OpenMarks;

const MAX_SIDE = 2400;
/** Each pixel takes about five bytes while it's worked on. */
const MAX_PIXELS = 60_000_000;

/** Keeps ordinary photos untouched, and shrinks or converts anything too large or unusual for a browser. */
function preparePhoto(string $bytes): array
{
    $bad = new HttpError(400, "That photo couldn't be read. Try a JPEG or PNG.");
    $info = @getimagesizefromstring($bytes);
    $mime = $info['mime'] ?? '';
    if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], true)) {
        // iPhones and scanners use formats that only ImageMagick may know.
        $bytes = convertOther($bytes) ?? throw $bad;
        $info = @getimagesizefromstring($bytes) ?: throw $bad;
        $mime = 'image/jpeg';
        $converted = true;
    }
    [$w, $h] = $info;
    if ($w < 1 || $h < 1 || $w * $h > MAX_PIXELS) throw new HttpError(400, 'That photo is too large. The limit is 60 megapixels.');
    $im = @imagecreatefromstring($bytes) ?: throw $bad;
    $turn = $mime === 'image/jpeg' ? orientation($bytes) : 1;
    $keep = $mime !== 'image/gif' && max($w, $h) <= MAX_SIDE;
    $image = $keep ? $bytes : jpeg(turned(fitted($im, min(1, MAX_SIDE / max($w, $h))), $turn), 86);
    // The thumbnail fills 480 by 360, cropped from the middle.
    $sideways = $turn >= 5;
    [$tw, $th] = $sideways ? [360, 480] : [480, 360];
    $scale = max($tw / $w, $th / $h);
    [$sw, $sh] = [min($w, $tw / $scale), min($h, $th / $scale)];
    $t = blank($tw, $th);
    imagecopyresampled($t, $im, 0, 0, (int) round(($w - $sw) / 2), (int) round(($h - $sh) / 2), $tw, $th, (int) round($sw), (int) round($sh));
    return ['mime' => $keep ? $mime : 'image/jpeg', 'image' => $image, 'thumb' => jpeg(turned($t, $turn), 78)];
}
function blank(int $w, int $h): \GdImage
{
    $t = imagecreatetruecolor(max(1, $w), max(1, $h));
    imagefill($t, 0, 0, 0xffffff);
    return $t;
}
function fitted(\GdImage $im, float $scale): \GdImage
{
    [$w, $h] = [imagesx($im), imagesy($im)];
    $t = blank((int) round($w * $scale), (int) round($h * $scale));
    imagecopyresampled($t, $im, 0, 0, 0, 0, imagesx($t), imagesy($t), $w, $h);
    return $t;
}
function jpeg(\GdImage $im, int $quality): string
{
    ob_start();
    imagejpeg($im, null, $quality);
    return ob_get_clean();
}
/** Which way up the camera was, from 1 to 8. */
function orientation(string $jpeg): int
{
    if (!function_exists('exif_read_data')) return 1;
    $f = fopen('php://memory', 'r+b');
    fwrite($f, $jpeg);
    rewind($f);
    $n = (int) ((@exif_read_data($f) ?: [])['Orientation'] ?? 1);
    return $n >= 1 && $n <= 8 ? $n : 1;
}
function turned(\GdImage $im, int $orientation): \GdImage
{
    $angle = [3 => 180, 4 => 180, 5 => 270, 6 => 270, 7 => 90, 8 => 90][$orientation] ?? 0;
    if ($angle) $im = imagerotate($im, $angle, 0);
    if (in_array($orientation, [2, 4, 5, 7], true)) imageflip($im, IMG_FLIP_HORIZONTAL);
    return $im;
}
function convertOther(string $bytes): ?string
{
    $heic = substr($bytes, 4, 4) === 'ftyp';
    $tiff = in_array(substr($bytes, 0, 4), ["II*\0", "MM\0*"], true);
    if (!class_exists(\Imagick::class) || !($heic || $tiff)) return null;
    try {
        $im = new \Imagick();
        // The format is named, so ImageMagick can't be talked into treating the file as anything else.
        $im->readImageBlob($bytes, $heic ? 'heic:photo' : 'tiff:photo');
        $im->setIteratorIndex(0);
        if ($im->getImageWidth() * $im->getImageHeight() > MAX_PIXELS) return null;
        $im->autoOrient();
        $im->setImageBackgroundColor('white');
        $im = $im->mergeImageLayers(\Imagick::LAYERMETHOD_FLATTEN);
        $im->thumbnailImage(min(MAX_SIDE, $im->getImageWidth()), min(MAX_SIDE, $im->getImageHeight()), true);
        $im->setImageFormat('jpeg');
        $im->setImageCompressionQuality(86);
        return $im->getImageBlob();
    } catch (\ImagickException) {
        return null;
    }
}

const DOCUMENT_BYTES = 25 << 20;
const OFFICE = 'application/vnd.openxmlformats-officedocument';
/** Nothing here can run in a browser as a page of this site, which is why web pages and SVG are missing. */
const DOCUMENT_TYPES = [
    'pdf' => 'application/pdf', 'txt' => 'text/plain', 'md' => 'text/plain', 'log' => 'text/plain', 'csv' => 'text/csv', 'rtf' => 'application/rtf',
    'doc' => 'application/msword', 'docx' => OFFICE . '.wordprocessingml.document', 'xls' => 'application/vnd.ms-excel', 'xlsx' => OFFICE . '.spreadsheetml.sheet',
    'ppt' => 'application/vnd.ms-powerpoint', 'pptx' => OFFICE . '.presentationml.presentation',
    'odt' => 'application/vnd.oasis.opendocument.text', 'ods' => 'application/vnd.oasis.opendocument.spreadsheet', 'odp' => 'application/vnd.oasis.opendocument.presentation',
    'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'gif' => 'image/gif', 'heic' => 'image/heic', 'tif' => 'image/tiff', 'tiff' => 'image/tiff',
    'gpx' => 'application/gpx+xml', 'kml' => 'application/vnd.google-earth.kml+xml', 'kmz' => 'application/vnd.google-earth.kmz', 'zip' => 'application/zip',
];
/** Shown in the browser. Everything else is saved to the person's downloads. */
const VIEWABLE = ['application/pdf', 'text/plain', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/** Checks a file before it's attached. `$already` is how many the mark has. */
function checkDocument(mixed $name, string $data, int $already): array
{
    if ($data === '') throw new HttpError(400, 'That file is empty.');
    if (strlen($data) > DOCUMENT_BYTES) throw new HttpError(413, 'Documents can be up to 25 MB each.');
    if ($already >= 50) throw new HttpError(400, 'A mark can have up to 50 documents.');
    // Folders, control characters and the marks that make a name read backwards have no place in a file name.
    $whole = trimmed(preg_replace('/[\p{Cc}\p{Cf}"]/u', '', preg_replace('~^.*[\\\\/]~s', '', is_string($name) ? $name : '')) ?? '');
    $dot = strrpos($whole, '.');
    $ending = $dot === false ? '' : mb_strtolower(substr($whole, $dot + 1));
    $mime = $dot > 0 ? DOCUMENT_TYPES[$ending] ?? null : null;
    if (!$mime) throw new HttpError(400, "That kind of file can't be attached. Use a PDF, Office document, text file, picture, GPX, KML, KMZ or ZIP.");
    return ['name' => mb_substr(substr($whole, 0, $dot), 0, 150) . ".$ending", 'mime' => $mime, 'data' => $data];
}
function documentHeaders(array $d): array
{
    // Written the way the Node server writes it: a few marks JavaScript leaves alone stay as they are.
    $name = preg_replace_callback("/['()*]/", fn($c) => '%' . dechex(ord($c[0])), str_replace(['%21', '%27', '%28', '%29', '%2A'], ['!', "'", '(', ')', '*'], rawurlencode($d['name'])));
    return [
        'content-type' => $d['mime'] === 'text/plain' ? 'text/plain; charset=utf-8' : $d['mime'],
        'content-disposition' => (in_array($d['mime'], VIEWABLE, true) ? 'inline' : 'attachment') . "; filename*=UTF-8''$name",
        'cache-control' => 'private, max-age=31536000, immutable',
    ];
}
