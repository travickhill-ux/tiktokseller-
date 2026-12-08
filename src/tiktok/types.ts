/** The parts of TikTok Shop API (version 202309) responses this server uses. */

export interface ApiEnvelope<T> {
  code: number;
  message: string;
  request_id?: string;
  data?: T;
}

export interface ProductImage {
  uri: string;
  urls?: string[];
  height?: number;
  width?: number;
}

export interface SkuInventory {
  warehouse_id: string;
  quantity: number;
}

export interface Sku {
  id: string;
  seller_sku?: string;
  price?: {
    currency: string;
    sale_price?: string;
    tax_exclusive_price?: string;
  };
  inventory?: SkuInventory[];
  sales_attributes?: { name?: string; value_name?: string }[];
}

export interface Product {
  id: string;
  title: string;
  description?: string;
  status?: string;
  main_images?: ProductImage[];
  skus?: Sku[];
  update_time?: number;
}

export interface ProductSummary {
  id: string;
  title: string;
  status?: string;
  skus?: Sku[];
  update_time?: number;
}

export interface SearchProductsData {
  products?: ProductSummary[];
  next_page_token?: string;
  total_count?: number;
}

export interface AuthorizedShop {
  id: string;
  name: string;
  region: string;
  seller_type?: string;
  cipher: string;
  code?: string;
}

export type ProductStatusFilter =
  | "ALL"
  | "DRAFT"
  | "PENDING"
  | "FAILED"
  | "ACTIVATE"
  | "SELLER_DEACTIVATED"
  | "PLATFORM_DEACTIVATED"
  | "FREEZE"
  | "DELETED";
