# tiktokseller

An MCP server that lets Claude (or any MCP client) manage your TikTok Shop products.
Every edit is saved as a **draft** first. Nothing changes in your shop until you
review the draft and approve it.

## What it does

- Lists your products, with each SKU's price and stock per warehouse.
- Drafts edits to titles, descriptions, main images, prices and inventory.
- Shows each draft as before and after values.
- Submits a draft only after you approve it. Before sending, it checks that the product
  hasn't changed on TikTok Shop since you made the draft. If it has, nothing is sent and
  you're shown what changed.

Price and inventory changes take effect on the live shop as soon as they are submitted.
Orders and deleting products are out of scope.

## Tools

| Tool | What it does | Changes the shop? |
|---|---|---|
| `get_shop_status` | Checks credentials and lists the shops you authorized | No |
| `list_products` | Lists products a page at a time | No |
| `get_product` | One product's details, SKUs, prices and stock | No |
| `draft_product_edit` | Saves changes as a draft, merged into the product's pending draft if it has one | No |
| `import_product_edits` | Drafts edits from a CSV spreadsheet, one draft per product (see `tiktok-shop/product-data/`) | No |
| `list_drafts` / `get_draft` | Shows drafts and their before and after values | No |
| `discard_draft` | Throws a pending draft away | No |
| `submit_draft` | Returns a preview; with `confirm: true` it sends the draft | **Yes** |

A draft is submitted in three steps: details (title, description, images), then prices,
then inventory. If a step fails, the later steps aren't sent. The draft is then marked
`partially_submitted` or `failed`, with the error for each step.

Image URLs in a draft are downloaded and uploaded to TikTok Shop when the draft is
submitted. To keep an existing image, give its `uri`, as `get_product` shows it.

## What else is in this repo

| Folder | What's in it |
|---|---|
| `tiktok-shop/product-data/` | A CSV template for planning product edits in a spreadsheet, plus an example |
| `instagram-vids/reels-scripts/` | A reel script template and three ready-made scripts |
| `instagram-vids/prompts/` | Prompts for making each reel's voiceover, clips, music and cover in Artlist |
| `facebook/dm-flows/` | Ready-to-use replies for common customer DMs, with when to hand off to a person |

## Setup

You need Node.js 20 or later and a TikTok Shop seller account.

### 1. Create a TikTok Shop app

1. In [TikTok Shop Partner Center](https://partner.tiktokshop.com), create an app (a
   custom app for your own shop is enough).
2. Give it the product scopes: reading products and editing products, prices and
   inventory.
3. Note its **App key** and **App secret**.

### 2. Install and build

```bash
git clone https://github.com/travickhill-ux/tiktokseller-.git
```

```bash
cd tiktokseller- && npm install && npm run build
```

### 3. Authorize your shop

Open your app's authorization link in Partner Center, sign in as the seller and approve
it. You're redirected with a `code=` value in the URL. Swap it for tokens:

```bash
TIKTOK_APP_KEY=your_key TIKTOK_APP_SECRET=your_secret node dist/index.js auth --code THE_CODE
```

The tokens are saved in `~/.tiktokseller/tokens.json` (readable only by you) and
refreshed automatically. Instead, you can set `TIKTOK_ACCESS_TOKEN` and
`TIKTOK_REFRESH_TOKEN` yourself.

### 4. Add it to Claude

For Claude Desktop, add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "tiktokseller": {
      "command": "node",
      "args": ["/absolute/path/to/tiktokseller-/dist/index.js"],
      "env": {
        "TIKTOK_APP_KEY": "your_key",
        "TIKTOK_APP_SECRET": "your_secret"
      }
    }
  }
}
```

For Claude Code:

```bash
claude mcp add tiktokseller -e TIKTOK_APP_KEY=your_key -e TIKTOK_APP_SECRET=your_secret -- node /absolute/path/to/tiktokseller-/dist/index.js
```

Then ask something like "list my live TikTok Shop products" or "draft a 10% price cut on
the Cotton Tee".

## Configuration

| Variable | Required | Notes |
|---|---|---|
| `TIKTOK_APP_KEY` | Yes | From Partner Center |
| `TIKTOK_APP_SECRET` | Yes | From Partner Center |
| `TIKTOK_ACCESS_TOKEN` / `TIKTOK_REFRESH_TOKEN` | No | Use these instead of `auth --code` |
| `TIKTOK_SHOP_CIPHER` | Only with several shops | Found automatically when you authorized one shop; `get_shop_status` lists the ciphers |
| `TIKTOKSELLER_DATA_DIR` | No | Where drafts and tokens are kept; defaults to `~/.tiktokseller` |

See `.env.example`.

## Development

```bash
npm test
```

```bash
npm run typecheck
```

The tests run against an in-memory fake of the TikTok Shop API. It checks every
request's signature, token and shop cipher, and applies edits to a sample product.

## Status and known gaps

- Built against TikTok Shop Open API version `202309`: request signing, token
  get/refresh, product search and detail, partial edit, price and inventory updates,
  and image upload. It has **not yet been run against a live shop**. Try it on a test
  product first.
- Drafts live in a local JSON file, so run one copy of the server at a time.
- Only main images can be changed. Size charts, variant images, attributes and
  category changes aren't supported.
- `title_contains` in `list_products` filters only the page returned, not the whole
  catalog.
