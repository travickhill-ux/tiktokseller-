import { describe, expect, it } from "vitest";
import { editsFromCsv, parseCsv } from "../src/drafts/csv.js";

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, commas and newlines inside fields", () => {
    const rows = parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n\n');
    expect(rows).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
    ]);
  });

  it("rejects an unclosed quote", () => {
    expect(() => parseCsv('a\n"oops')).toThrow(/never closed/);
  });
});

describe("editsFromCsv", () => {
  it("groups rows into one request per product", () => {
    const { requests, errors } = editsFromCsv(
      [
        "product_id,sku_id,title,description,images,price,quantity,warehouse_id",
        "P1,,New Title,,https://a.example/1.jpg | img/old,,,",
        "P1,TEE-S,,,,$17.50,8,",
        "P1,TEE-M,,,,,12,W2",
        "P2,,,<p>Better copy</p>,,,,",
      ].join("\n"),
    );
    expect(errors).toEqual([]);
    expect(requests).toEqual([
      {
        productId: "P1",
        title: "New Title",
        images: ["https://a.example/1.jpg", "img/old"],
        prices: [{ skuId: "TEE-S", amount: "17.50" }],
        inventory: [
          { skuId: "TEE-S", quantity: 8, warehouseId: undefined },
          { skuId: "TEE-M", quantity: 12, warehouseId: "W2" },
        ],
      },
      { productId: "P2", description: "<p>Better copy</p>" },
    ]);
  });

  it("skips a whole product when one of its rows is bad, and keeps the others", () => {
    const { requests, errors } = editsFromCsv(
      ["product_id,sku_id,title,price,quantity", "P1,,Title A,,", "P1,,Title B,,", "P2,S1,,9.99,", "P3,,,5.00,", "P4,S1,,,two"].join("\n"),
    );
    expect(requests.map((request) => request.productId)).toEqual(["P2"]);
    expect(errors).toEqual([
      { line: 3, productId: "P1", error: "title is given twice with different values." },
      { line: 5, productId: "P3", error: "price, quantity and warehouse_id need a sku_id on the same row." },
      { line: 6, productId: "P4", error: 'quantity "two" is not a whole number.' },
    ]);
  });

  it("reports missing and unknown columns", () => {
    expect(editsFromCsv("sku_id,price\nS1,2").errors[0].error).toMatch(/Missing column: product_id/);
    expect(editsFromCsv("product_id,colour\nP1,red").errors[0].error).toMatch(/Unknown column\(s\): colour/);
    expect(editsFromCsv("product_id,price\n").errors[0].error).toMatch(/no rows/);
  });
});
