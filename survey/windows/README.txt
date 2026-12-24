OpenSurvey for Windows

Works on 64-bit Windows 10 or 11, with nothing else to install.

First: if this came as a ZIP file, right-click it, choose Extract All, and use
the folder that makes. It can't start from inside the ZIP. Documents or
Downloads is a good place for it, but not a OneDrive folder.

1. Double-click "Start OpenSurvey". If Windows shows a blue "protected your PC"
   box, choose More info, then Run anyway.
2. The first time, it unpacks for a few seconds and asks you to choose a
   username and password. Nothing shows as you type the password.
3. It opens in your browser at http://localhost:8090.

Keep the black window open while you use OpenSurvey. Close it to stop.

If the OpenMarks folder is beside this one, its depth charts are used from there.
OpenMarks and OpenSurvey can run at the same time.

To get a new version, close the black window, then extract the new ZIP over this
folder and choose to replace the files. Your data is left as it is.

Everything you add is kept in the "data" folder. To move OpenSurvey to another
computer, copy this whole folder. To remove it, delete this folder.

A copy of the database is saved in data\backups each day you start OpenSurvey.
To go back to one, close the black window, rename data\opensurvey.db to keep it,
then copy the backup into "data" and name it opensurvey.db. If there are files
named opensurvey.db-wal or opensurvey.db-shm, move them out as well. The depths
and pictures of surveys, in data\surveys, are not in these copies. Account in
OpenSurvey can download a copy to keep on another disk.

To try it on a phone or tablet on the same Wi-Fi, use "Start for phone and
tablet" and open the address it shows. If Windows asks, allow access on private
networks. Only do this on a Wi-Fi network you trust.

The Android app copies the database to a phone for use without a connection. It
asks for the address that "Start for phone and tablet" shows, and your login:
https://github.com/DeepFocusAU/openmarks/releases
