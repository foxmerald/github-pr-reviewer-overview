# GitHub PR Reviewer Overview

Small Chrome extension that adds a reviewer-status column to GitHub pull request list pages.

## What It Does

On repository pull request overview pages such as `https://github.com/<owner>/<repo>/pulls`, the extension:

- adds a `Reviewers` column on desktop layouts
- fetches each pull request page with your existing GitHub session
- parses the sidebar `Reviewers` section
- shows a condensed status per reviewer

Supported states:

- `Approved`
- `Changes requested`
- `Reviewed`
- `Open`

## Load It In Chrome

1. Open `chrome://extensions`.
2. Enable `Developer mode`.
3. Click `Load unpacked`.
4. Select this folder:

   `tools/chrome_extensions/github-pr-reviewer-overview`

5. Open any GitHub repository pull request list page.

## Example

### Before

<img width="1106" height="802" alt="before" src="https://github.com/user-attachments/assets/7a613bf0-92b3-4be2-9672-a7b6c158843d" />

### After

<img width="1106" height="802" alt="after" src="https://github.com/user-attachments/assets/94c3b619-6c49-4861-a96f-e8c7293b9e61" />


## Notes

- The extension is injected on repository-scoped GitHub pages so it survives GitHub Turbo navigation, but it only renders on pull request list pages.
- It relies on the HTML GitHub already renders, not on API tokens.
- Reviewer parsing is intentionally tolerant because GitHub markup changes over time.

## Privacy

- The extension reads GitHub pull request list pages and the linked pull request pages needed to extract reviewer state.
- The extension uses your existing GitHub browser session to request those pull request pages from github.com.
- The extension does not require API tokens.
- The extension does not send data to any third-party server.
- The extension does not store pull request or reviewer data outside the current browser page session.

## Troubleshooting

- If the reviewer column does not appear after updating the extension, reload it in `chrome://extensions` and then refresh the GitHub tab.
- If you navigate to the pull request list from another repository tab, the extension should still activate because it is injected on repository-scoped GitHub pages and gated at runtime to `/owner/repo/pulls` URLs.
