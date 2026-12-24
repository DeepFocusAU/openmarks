# OpenSurvey

OpenSurvey is a database of underwater surveys and the targets found in them.

**What it does**
- Keeps tens of thousands of targets in three levels of coloured categories, such as Dive sites, Potential sites, Walls. Move them one at a time or in groups, with undo. Where each target came from and its ranking stay with it.
- Imports targets from GPX, KML, KMZ, Excel, CSV, shapefile (as a ZIP) and OziExplorer files, and suggests a category from the file's folders.
- Loads survey data: soundings (XYZ, CSV), GeoTIFF depth grids, side scan sonar pictures and magnetometer readings. Surveys show as coloured depths, contours, pictures and points, with a 3D view.
- Records what each target turned out to be: wreck, reef, rock, nothing there, or confirmed not a wreck.
- Publishes chosen targets to OpenMarks as marks and collections.
- Reads sonar logs: Lowrance (SL2, SL3), Humminbird (DAT and SON), XTF, JSF and NMEA. They become depths and side scan pictures, with corrections for tide and sounder depth.
- Looks for possible targets in depths and magnetometer readings, and adds the ones you choose.
- Shows relief, slope and the change between two surveys, and works out areas, volumes and heights from sonar shadows.
- Scrolls through a side scan recording as it was made. Mark a target, measure it, and keep its picture with it.
- Plans search lines over an area or around a target, and exports them as GPX or KML.
- Saves a survey's picture and depth contours for Google Earth, or its depth grid as a GeoTIFF.
- Prints a report of chosen targets, which can be saved as a PDF.
- Keeps filters under a name.
- Shows targets in a sortable table, finds and merges duplicates, and lists recent changes with undo.
- Saves a backup each day you start it on Windows.
- Has an Android app that works offline and syncs with the computer.

**Windows (64-bit, Windows 10 or 11)**
1. From the [releases](https://github.com/DeepFocusAU/openmarks/releases), download `OpenSurvey-X.Y-windows.zip`, right-click it and choose **Extract All**.
2. Open the new `OpenSurvey` folder and double-click **Start OpenSurvey**. If Windows shows a blue "protected your PC" box, choose **More info**, then **Run anyway**.
3. Choose a username and password. It then opens in your browser at http://localhost:8090. Keep the black window open while you use it.

**Android (8 or newer)**
1. On the computer, close OpenSurvey, then double-click **Start for phone and tablet**. It shows an address.
2. On a phone on the same Wi-Fi, download and open `OpenSurvey-X.Y.apk`, and allow the install if Android asks.
3. Sign in with that address and your OpenSurvey login. To see a survey's map offline, open the survey and press **Keep on this phone**.

**Good to know**
- Everything stays in the `data` folder on your own computer.
- Seabed depth charts aren't included. The map shows land, satellite and ocean backgrounds, and any surveys you load.
- Sonar logs have only been tried with made-up recordings so far. If one of yours looks wrong, please report it.
- Raw multibeam files (.all, .s7k) need exporting as XYZ, CSV or GeoTIFF first.
- This is an early version, so keep your original files.
- Not for navigation.
- To update from an earlier version, close OpenSurvey, extract the new ZIP over the old folder and replace the files. Your data stays.
