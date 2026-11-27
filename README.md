# PRO Builder

A web app for building Product Regulatory Overviews (PROs) from one template and a shared phrase library. It runs entirely in the browser and is hosted on GitHub Pages. All data is kept in a separate **private** GitHub repo.

**App:** https://sanjansarang1.github.io/pro-builder/
**Data:** https://github.com/sanjansarang1/pro-builder-data (private)

## What it does

- **Template:** every section and subsection, in order.
- **Phrase library:** several wording options per section. Each phrase is stored once and versioned, with an approval step.
- **Phrase codes:** every phrase has a visible code built as section-subsection-number, e.g. `INV-KR-01` (Chemical Inventories, Korea, option 1) or `PFAS-01`. Codes appear in the library, the product pickers, approvals and exports, and you can search by them. New phrases get the next free number automatically, and numbers are never reused. Section abbreviations are set under **Template**. Changing one only affects phrases created afterwards, so existing codes never change.
- **Products:** pick one option per section, or several for lists. A section with nothing picked is left out of the PDF.
- **Central updates:** change a phrase once and approve it. Every product using it is flagged, and you re-issue them all in one go.
- **Version history:** every save is a git commit in the data repo, signed by the GitHub user who made it. Issued PDFs are stored with the exact phrase versions used, and any two revisions can be compared.
- **Import:** load existing PRO PDFs. Matching wording is linked to the library, and anything different becomes a draft for review.

PDFs are generated and read in your browser. Nothing goes to any server except GitHub.

## First-time setup (owner)

1. **Turn on Pages:** in this repo, go to **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `(root)` → Save**. After about a minute the app is live at the address above.
2. **Create your sign-in token:** go to https://github.com/settings/personal-access-tokens/new and set:
   - Repository access: **Only select repositories → `pro-builder-data`**
   - Permissions → Repository → **Contents: Read and write**
3. Open the app, paste the token and click **Load starter library**. That fills the data repo with the template and phrases from the public Marlex® HGX-030SP PRO (Rev 2) as its first commit.

## Adding colleagues

Each person needs a GitHub account and their own token with access to `pro-builder-data`.

- **Simplest:** add them as collaborators on `pro-builder-data` (Settings → Collaborators). Personal-account collaborators must use a **classic** token (https://github.com/settings/tokens/new) with the `repo` scope, because fine-grained tokens only work on repos owned by yourself or an organization.
- **Better for a team:** move `pro-builder-data` into a free GitHub **organization** (Settings → Transfer). Members can then use fine-grained tokens limited to that one repo. After the move, update `owner` in `js/config.js`.

Optional, in the app's **Settings**: list approvers by GitHub username, and turn on the four-eyes rule so authors can't approve their own changes.

## Everyday use

- **Import PDFs:** select many PDFs at once. Each becomes a product, with revision, date and values like the phthalate ppm read from the text.
- **Edit wording for everyone:** Phrase library → open the phrase → edit → Save. This makes a draft; approve it under Approvals, then issue the flagged products from Re-issue.
- **Edit wording for only some products:** add a new option to the section, then on the old phrase's page tick those products and click **Switch ticked to this**.
- **Roll back:** open the phrase → Version history → **Restore** an old version → approve it.
- **Compare revisions:** open the product → History → compare.

When two people save at the same moment, the app re-applies the second change on top of the first, so neither save is lost.

## Phrase formatting

| Type | Result |
|---|---|
| a line of text | its own paragraph |
| `- item` | bullet point |
| `**bold**` | bold |
| `^1^` | superscript footnote marker |
| `## Heading` | heading line inside the phrase |
| `{product_name}`, `{family}`, `{company}`, `{any_field}` | filled in per product |

## Notes

- Keep `pro-builder-data` **private**. The app warns you if it is public.
- Tokens are stored only in each person's browser. Use **Settings → Sign out** on shared computers.
- Starter phrases loaded as **drafts** (e.g. "Korea – On or in compliance", "CPChem only" disclaimer) are example alternatives. Check them before approving.
- This is a working prototype, not a validated system. Review issued documents as you do today.

## Code

Plain HTML and JavaScript with no build step. `js/app.js` handles start-up and routing, `js/views.js` the screens, `js/github.js` storage (one commit per save via the Git Data API), `js/doc.js` and `js/render.js` document assembly and PDF output (pdfmake), and `js/importer.js` PDF import (pdf.js). Third-party libraries are in `vendor/` with their licenses.
