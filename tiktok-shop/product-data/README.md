# Product edit spreadsheets

Plan TikTok Shop product changes in a spreadsheet, then turn them into drafts in one go.
Nothing changes in your shop until you review each draft and submit it.

## How to use it

1. Copy `product-edits-template.csv` and open it in Google Sheets, Excel or Numbers.
2. Fill in one row per change (see the columns below). Leave a cell empty to keep the
   current value.
3. Save it as CSV.
4. Ask Claude: *"Import the edits in tiktok-shop/product-data/spring-prices.csv"*. The
   `import_product_edits` tool makes one draft per product and lists any rows it skipped.
5. Review the drafts ("show my pending drafts") and submit the ones you want.

`product-edits-example.csv` shows a filled-in sheet. Its IDs are made up, so importing it
as it is only produces errors.

## Columns

| Column | Use it for | Notes |
|---|---|---|
| `product_id` | Every row | The product's ID, as `list_products` shows it |
| `sku_id` | Price and stock rows | The SKU ID or your seller SKU, like `TEE-S` |
| `title` | New title | On any one row of the product |
| `description` | New description | HTML is allowed. Wrap it in quotes if it contains commas |
| `images` | New main images | Full list in display order, separated by `\|`. Public image URLs, or image URIs already on TikTok Shop |
| `price` | New price for that SKU | Like `17.50`. Uses the SKU's current currency |
| `quantity` | New stock level for that SKU | The new total, not an amount to add |
| `warehouse_id` | Which warehouse the stock is in | Only needed if the SKU is stocked in more than one warehouse |

## Rules

- One product can take several rows: one for its title or images, one per SKU for price
  and stock.
- If one row of a product has a problem, that whole product is skipped and reported, so
  it's never half changed. The other products are still drafted.
- If a product already has a pending draft, the new changes are merged into it.
- Price and stock changes go live the moment a draft is submitted. Check them in the
  draft preview first.
