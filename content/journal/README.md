# Journal

The Journal at raisedbyvolcanoes.com/journal is built from the post files in `posts/`.

## Posting from Mailchimp (the usual way)

Send a regular email campaign to your audience in Mailchimp. Within about six hours it
appears in the Journal as its own page, with your images, text and buttons, styled like the
rest of the site. Mailchimp's header logo, social icons and footer (unsubscribe, address)
are left out automatically.

- The email's subject line becomes the title.
- The first image becomes the cover photo.
- Only campaigns that show in your Mailchimp campaign archive are picked up (this is
  Mailchimp's default for regular campaigns).
- Campaigns sent before `importSince` in `config.json` are ignored.

To post it straight away instead of waiting: GitHub → Actions → Journal → Run workflow.

## Keeping a newsletter out of the Journal

Add its subject line to `skip` in `config.json`, for example:

    "skip": ["Holiday discount code"]

## Editing or hiding a post

Each post is a file in `posts/`. Edit the text there, or add `"hidden": true` to take it
off the site. The pages rebuild on their own after you save the change on GitHub.

## Replacing a site post with its newsletter

If a newsletter has the same subject line as a post that is already on the site
(for example "The Print Collection is open"), the newsletter replaces that post at the
same address, so the Journal shows exactly what your subscribers received.
