# Book downloads — Google Sheets integration

This implementation replaces the email workflow. The current GitHub Pages site requires name, telephone, email, professional status, employer/university, and consent. It will not claim success or initiate a download unless the service confirms the registration.

## Setup (one-time)
1. Create a private Google Sheet named **Shaker — Book Downloads**. Do not share it publicly. Open Extensions > Apps Script.
2. Copy the entire `google-apps-script.gs` file into the Apps Script editor (Code.gs).
3. Open Project Settings > Script properties. Add these properties:
   - `SHEET_ID`: the ID between /d/ and /edit in the Google Sheet URL.
   - `BOOK_PROMPT_ENGINEERING_URL`: HTTPS download URL for the first PDF.
   - `BOOK_DESIGN_CONCEPT_URL`: HTTPS download URL for the second PDF.
   - `BOOK_DIGITAL_TRANSFORMATION_URL`: HTTPS download URL for the third PDF.
   Book links must permit the intended recipients to download the files. For a basic Google Drive implementation, use owner-authorized shared download links. Test from a signed-out browser. A permanent shared link can be forwarded and bypasses the registration form; do not use this method when strict access control is required. Private object storage with short-lived signed URLs is the alternative.
4. In Apps Script, run `setupRegister` once and approve the spreadsheet permissions. This creates the Downloads tab.
5. Deploy > New deployment > Web app. Execute as Me; Who has access: Anyone. If your Workspace administrator prohibits anonymous web apps, use an approved server instead.
6. Copy the deployed /exec URL into `book-download-config.js`, setting window.BOOK_DOWNLOAD_ENDPOINT. Commit that change to GitHub.
7. Test all three books, both languages, all three professional-status branches, including an iPhone/mobile browser. Submit test data only, verify the row and download, and delete the test records. If cross-origin requests fail, do not change to no-cors, which cannot confirm that a row was saved. Use a CORS-enabled backend/proxy instead.

## Data and reporting
Every successful new request adds one row with timestamp, book, name, phone, email, professional status, employer or university, language and consent. Retries with the same request ID do not create duplicate records. A new request by the same person is recorded separately. The status indicates that a download link was issued, not that the browser completed transferring the PDF. Filter by book or email, use pivot tables for totals, and export via File > Download > Microsoft Excel (.xlsx). Keep the sheet private, limit access to authorized staff, and set an appropriate retention period. No credentials, live visitor data or PDFs are placed in the public GitHub repository.

Google Drive links may show a preview or a download confirmation rather than starting the download automatically. For strict access control and verifiable link-access counts, migrate the PDF storage to private storage and issue short-lived signed links via the backend. The script is a prototype for low-volume usage and should be tested and protected against automated spam before a public campaign.
