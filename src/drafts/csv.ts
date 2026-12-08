import type { EditRequest } from "./service.js";

/** The columns of the product edit spreadsheet. Empty cells mean "leave as is". */
export const CSV_COLUMNS = [
  "product_id",
  "sku_id",
  "title",
  "description",
  "images",
  "price",
  "quantity",
  "warehouse_id",
] as const;

export interface CsvRowError {
  /** 1-based line number in the file, counting the header as line 1. */
  line: number;
  productId?: string;
  error: string;
}

export interface ParsedEdits {
  requests: EditRequest[];
  errors: CsvRowError[];
}

/** Parses CSV text (RFC 4180: quoted fields, doubled quotes, newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const input = text.replace(/^﻿/, "");

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (inQuotes) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (inQuotes) throw new Error("The CSV has a quote that is never closed.");
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

/**
 * Turns spreadsheet rows into one edit request per product. Product fields
 * (title, description, images) may sit on any of the product's rows; SKU fields
 * (price, quantity, warehouse_id) need a sku_id on the same row. A product with
 * a bad row is left out entirely and reported, so it is never half drafted.
 */
export function editsFromCsv(text: string): ParsedEdits {
  const rows = parseCsv(text);
  if (rows.length === 0) return { requests: [], errors: [{ line: 1, error: "The file is empty." }] };

  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const missing = ["product_id"].filter((column) => !header.includes(column));
  if (missing.length) {
    return { requests: [], errors: [{ line: 1, error: `Missing column: ${missing.join(", ")}` }] };
  }
  const unknown = header.filter((column) => column && !(CSV_COLUMNS as readonly string[]).includes(column));
  if (unknown.length) {
    return {
      requests: [],
      errors: [{ line: 1, error: `Unknown column(s): ${unknown.join(", ")}. Allowed: ${CSV_COLUMNS.join(", ")}` }],
    };
  }

  if (rows.length === 1) return { requests: [], errors: [{ line: 2, error: "The file has a header but no rows." }] };

  const byProduct = new Map<string, EditRequest>();
  const failed = new Map<string, CsvRowError>();
  const errors: CsvRowError[] = [];

  rows.slice(1).forEach((cells, index) => {
    const line = index + 2;
    const cell = (column: string) => {
      const at = header.indexOf(column);
      return at >= 0 ? (cells[at] ?? "").trim() : "";
    };
    const productId = cell("product_id");
    if (!productId) {
      errors.push({ line, error: "product_id is empty." });
      return;
    }
    if (failed.has(productId)) return;

    const fail = (error: string) => {
      failed.set(productId, { line, productId, error });
      byProduct.delete(productId);
    };
    const request = byProduct.get(productId) ?? { productId };

    const setOnce = (key: "title" | "description", value: string) => {
      if (!value) return true;
      if (request[key] !== undefined && request[key] !== value) {
        fail(`${key} is given twice with different values.`);
        return false;
      }
      request[key] = value;
      return true;
    };
    if (!setOnce("title", cell("title")) || !setOnce("description", cell("description"))) return;

    const images = cell("images");
    if (images) {
      const list = images.split("|").map((image) => image.trim()).filter(Boolean);
      if (request.images && request.images.join("|") !== list.join("|")) {
        fail("images are given twice with different values.");
        return;
      }
      request.images = list;
    }

    const skuId = cell("sku_id");
    const price = cell("price");
    const quantity = cell("quantity");
    const warehouseId = cell("warehouse_id");
    if ((price || quantity || warehouseId) && !skuId) {
      fail("price, quantity and warehouse_id need a sku_id on the same row.");
      return;
    }
    if (price) {
      const amount = price.replace(/^\$/, "");
      request.prices = [...(request.prices ?? []), { skuId, amount }];
    }
    if (quantity) {
      if (!/^\d+$/.test(quantity)) {
        fail(`quantity "${quantity}" is not a whole number.`);
        return;
      }
      request.inventory = [
        ...(request.inventory ?? []),
        { skuId, quantity: Number(quantity), warehouseId: warehouseId || undefined },
      ];
    } else if (warehouseId) {
      fail("warehouse_id is given without a quantity.");
      return;
    }
    byProduct.set(productId, request);
  });

  return { requests: [...byProduct.values()], errors: [...errors, ...failed.values()] };
}
