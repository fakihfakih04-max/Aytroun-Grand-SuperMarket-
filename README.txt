AYTROUN — HD Product Photos (no R2 upload for product images)

Replace these four files together in the GitHub repository root:
index.html, admin.html, brand-filter.js, sw.js.
Do not delete or replace any other file or data folder.
After GitHub Pages deploys, open the store and admin page again.
In Admin > Products > Edit, choose the original photo, then Save Image Only.
The new product photo is prepared as WebP up to 1024 pixels and saved as small verified settings values; no R2 setup is required. Existing low resolution photos must be selected again.
Old photos, availability, prices and product IDs are preserved unless explicitly edited.
The existing Worker and database are still used for settings and store data.
Server deployment was not tested live. If the existing Worker rejects arbitrary settings keys or exceeds the size limit of its settings response, this method will need a different storage solution; image chunks increase the shared settings response as more photos are added.
Store logos and category image workflows are unchanged.
