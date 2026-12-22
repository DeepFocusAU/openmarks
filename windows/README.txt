OpenMarks for Windows

1. Double-click "Start OpenMarks". If Windows shows a blue "protected your PC"
   box, choose More info, then Run anyway.
2. The first time, it unpacks for about a minute and asks you to choose a
   password. Nothing shows as you type it.
3. The chart opens in your browser at http://localhost:8080.

Keep the black window open while you use OpenMarks. Close it to stop.

Everything you add is kept in the "data" folder. To move OpenMarks to another
computer, copy this whole folder. To remove it, delete this folder.

To try it on a phone or tablet on the same Wi-Fi, use "Start for phone and
tablet" and open the address it shows. If Windows asks, allow access on private
networks. Only do this on a Wi-Fi network you trust.

To sign in with Google as well as your password:
1. Open https://console.cloud.google.com/auth/clients and create a client of
   the type "Web application".
2. Add this authorized redirect URI:
   http://localhost:8080/api/google/callback
3. Download its JSON file, save it as google.json in the "data" folder, and
   start OpenMarks again.
4. Sign in with your password, open the account menu, and choose Connect Google.
Google doesn't accept home-network addresses, so on a phone or tablet use your
password.
