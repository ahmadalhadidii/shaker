# Book downloads — Google Sheets / private Drive integration

The bilingual website validates the required registration form, waits for a confirmed Google Sheets write, then retrieves the requested PDF in 4 MiB chunks using a short-lived signed grant. The browser assembles a PDF Blob and triggers the download locally. Visitors are never redirected to Google Drive. A manual download link is shown if a browser blocks automatic saving. No email is sent.

## One-time setup
1. Open the owner's private spreadsheet > Extensions > Apps Script. Paste the entire contents of `google-apps-script.gs` into Code.gs.
2. Upload the three final PDF files to the owner's Google Drive; leave access Restricted. Copy each file ID from its Drive link (between /d/ and /view).
3. In Apps Script > Project Settings > Script properties add:
   - SHEET_ID: the ID of the owner's spreadsheet (between /d/ and /edit).
   - BOOK_PROMPT_ENGINEERING_FILE_ID: first PDF ID.
   - BOOK_DESIGN_CONCEPT_FILE_ID: second PDF ID.
   - BOOK_DIGITAL_TRANSFORMATION_FILE_ID: third PDF ID.
   The files must be accessible to the account deploying the script. Do not put these IDs or secrets into the public site config. Use PDFs no larger than 100 MiB; optimize large print files for web delivery.
4. In the Apps Script editor, Services > + > Drive API > Add. For a standard Google Cloud project also enable Drive API in that project. The code uses DriveApp for file metadata and the authenticated Drive REST API for byte ranges.
5. Run setupRegister and approve requested Google permissions. It creates/formats the Downloads tab, and generates a private token signing secret automatically. Existing matching data is retained.
6. Deploy > New deployment > Web app. Execute as Me; Who has access: Anyone. Copy the URL ending /exec. If anonymous web apps are disallowed by the administrator, use a different approved backend.
7. Set window.BOOK_DOWNLOAD_ENDPOINT in the public repository's book-download-config.js to the /exec URL only. No Google credentials or file sharing URLs belong in that file.
8. Test in a signed-out browser, both languages, every book and every role. Confirm that a valid submission produces one spreadsheet row and a correct PDF, invalid submissions do not, retries do not duplicate rows, and a missing/expired token does not release a PDF. Verify Safari/iOS; a manual in-page download link is provided for browsers that block asynchronous automatic downloads. Delete test rows. If cross-origin POST/redirect handling fails, use an approved CORS-enabled proxy; do not use no-cors.

## Reporting and privacy
The register records each accepted request (date, book, name, phone, email, role, institution, consent and language). It records download authorization, not proof that the visitor saved or opened the file. A new registration by the same visitor is counted separately; retrying the same request ID does not create an extra row. Export via File > Download > Microsoft Excel (.xlsx). Keep the spreadsheet and PDFs restricted, and limit retention and staff access. The public endpoint can be abused by automated registrations; add rate limiting or CAPTCHA before a high-volume public campaign. Apps Script and Drive API quotas apply. The signed grant expires after 30 minutes; it is a bearer grant and can be reused until expiry. No system can prevent redistribution of a saved PDF.

The repository contains the implementation, not an activated Google deployment. The owner must configure the script properties, grant Google permissions and deploy the web app before the website can save or deliver files.
