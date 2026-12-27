// Invented shop application used by fixture mode. Every name here is made up.
// Files are listed by path; directories become nested estates (fixtureLayout.ts). Data-only files are not
// buildings: they only define shapes (cargo).
import type { BuildingKind } from '../types';

export interface FileSpec { path: string; kind?: BuildingKind; nloc?: number; functions?: number; maxCc?: number; churn?: number }
export interface CitySpec {
  id: string; name: string; role: 'backend' | 'frontend' | 'infra'; stack: string;
  /** component root: directories below it are the city's estates */
  root: string;
  files: (string | FileSpec)[];
}

const under = (dir: string, names: string[]) => names.map((n) => `${dir}/${n}`);

export const CITIES: CitySpec[] = [
  {
    id: 'c-api', name: 'Zaplecze', role: 'backend', stack: 'python', root: 'api/app', files: [
      { path: 'api/app/main.py', kind: 'entry', functions: 6 }, { path: 'api/app/deps.py', kind: 'config' },
      ...under('api/app/catalog', ['router.py', 'service.py', 'repository.py', 'images.py', 'pricing.py']),
      { path: 'api/app/catalog/importer.py', kind: 'integration' },
      { path: 'api/app/catalog/search/query.py', nloc: 520, functions: 19, maxCc: 9, churn: 3 },
      ...under('api/app/catalog/search', ['index.py', 'ranking.py']),
      'api/app/cart/router.py', { path: 'api/app/cart/service.py', nloc: 310, functions: 14, maxCc: 11, churn: 14 },
      { path: 'api/app/cart/discounts.py', nloc: 180, functions: 8, maxCc: 14, churn: 9 },
      ...under('api/app/cart', ['totals.py', 'validators.py', 'expiry.py']),
      'api/app/orders/router.py', { path: 'api/app/orders/service.py', nloc: 460, functions: 21, maxCc: 17, churn: 11 },
      { path: 'api/app/orders/repository.py', nloc: 210 }, { path: 'api/app/orders/tasks.py', kind: 'job' },
      ...under('api/app/orders', ['invoices.py', 'shipping.py', 'returns.py']),
      ...under('api/app/orders/reports', ['daily.py', 'exports.py', 'ledger_sync.py']),
      'api/app/users/router.py', { path: 'api/app/users/auth.py', kind: 'security' },
      ...under('api/app/users', ['service.py', 'sessions.py', 'passwords.py']),
      'api/app/payments/router.py', { path: 'api/app/payments/gateway.py', kind: 'integration', nloc: 240 },
      { path: 'api/app/payments/webhooks.py', kind: 'integration' }, ...under('api/app/payments', ['refunds.py', 'ledger.py']),
      { path: 'api/app/core/config.py', kind: 'config' }, { path: 'api/app/core/db.py', kind: 'repository' },
      { path: 'api/app/core/security.py', kind: 'security' }, { path: 'api/app/core/admin.py', kind: 'controller' },
      { path: 'api/app/core/scheduler.py', kind: 'job', nloc: 140 },
      ...under('api/app/core', ['errors.py', 'logging.py', 'middleware.py', 'pagination.py', 'clock.py']),
    ],
  },
  {
    id: 'c-web', name: 'Witryna', role: 'frontend', stack: 'typescript', root: 'web/src', files: [
      { path: 'web/src/main.tsx', kind: 'entry' }, { path: 'web/src/App.tsx', kind: 'layout', nloc: 120 },
      { path: 'web/src/router.tsx', kind: 'layout' }, { path: 'web/src/i18n.ts', kind: 'config' },
      ...under('web/src/features/orders/list', ['OrdersPage.tsx', 'OrderFilters.tsx', 'OrderTable.tsx', 'useOrderFilters.ts']),
      ...under('web/src/features/orders/detail', ['OrderDetailPage.tsx', 'OrderTimeline.tsx', 'ReturnForm.tsx']),
      'web/src/features/orders/ordersApi.ts',
      ...under('web/src/features/catalog/list', ['ProductListPage.tsx', 'ProductFilters.tsx', 'ProductTable.tsx', 'SearchBar.tsx']),
      ...under('web/src/features/catalog/detail', ['ProductPage.tsx', 'Gallery.tsx', 'Reviews.tsx']),
      'web/src/features/catalog/catalogApi.ts',
      ...under('web/src/features/cart', ['CartPage.tsx', 'CartLine.tsx', 'DiscountField.tsx', 'cartStore.ts', 'cartApi.ts']),
      { path: 'web/src/features/checkout/CheckoutPage.tsx', nloc: 290, functions: 12, maxCc: 12, churn: 8 },
      ...under('web/src/features/checkout', ['AddressForm.tsx', 'PaymentForm.tsx', 'paymentsApi.ts']),
      ...under('web/src/features/account', ['AccountPage.tsx', 'LoginPage.tsx', 'OrderHistory.tsx', 'userStore.ts', 'usersApi.ts']),
      { path: 'web/src/shared/ui/table/DataTable.tsx', nloc: 230, functions: 9, maxCc: 8, churn: 6 },
      ...under('web/src/shared/ui/table', ['TableHeader.tsx', 'Pager.tsx']),
      ...under('web/src/shared/ui', ['Button.tsx', 'Modal.tsx', 'Spinner.tsx', 'PriceTag.tsx', 'Breadcrumbs.tsx']),
      ...under('web/src/shared/hooks', ['useDebounce.ts', 'useFetch.ts']),
      { path: 'web/src/shared/api/client.ts', kind: 'client', nloc: 160 }, 'web/src/shared/api/errors.ts',
      ...under('web/src/shared', ['format.ts', 'theme.ts', 'analytics.ts']),
      ...under('web/src/layouts', ['Shell.tsx', 'Header.tsx', 'Footer.tsx']),
    ],
  },
  {
    id: 'c-ops', name: 'Warownia', role: 'infra', stack: 'docker', root: 'ops', files: [
      ...under('ops', ['Dockerfile', 'compose.yml', 'nginx.conf', 'deploy.sh']),
      { path: 'ops/scripts/seed.py', kind: 'other' }, 'ops/scripts/backup.sh',
      ...under('ops/monitoring', ['monitoring.yml', 'alerts.yml']),
    ],
  },
];

export interface EndpointSpec { method: string; path: string; fn: string; req?: string; res?: string; callers: string[] }
/** Gates of the fixture all stand in the backend's east wall, which faces the highway corridor. */
export interface GateSpec { id: string; name: string; side: 'E'; handler: string; endpoints: EndpointSpec[] }

const F = 'web/src/features/';
export const GATES: GateSpec[] = [
  { id: 'g-products', name: '/api/products', side: 'E', handler: 'catalog/router.py', endpoints: [
    { method: 'GET', path: '/api/products', fn: 'list_products', res: 'ProductList', callers: [F + 'catalog/catalogApi.ts', F + 'catalog/list/SearchBar.tsx'] },
    { method: 'GET', path: '/api/products/{id}', fn: 'get_product', res: 'ProductOut', callers: [F + 'catalog/catalogApi.ts'] },
    { method: 'POST', path: '/api/products', fn: 'create_product', req: 'ProductIn', res: 'ProductOut', callers: [] },
    { method: 'GET', path: '/api/categories', fn: 'list_categories', res: 'CategoryList', callers: ['web/src/layouts/Header.tsx'] },
  ] },
  { id: 'g-cart', name: '/api/cart', side: 'E', handler: 'cart/router.py', endpoints: [
    { method: 'GET', path: '/api/cart', fn: 'get_cart', res: 'CartOut', callers: [F + 'cart/cartApi.ts', F + 'cart/cartStore.ts'] },
    { method: 'POST', path: '/api/cart/items', fn: 'add_item', req: 'CartItemIn', res: 'CartOut', callers: [F + 'cart/cartApi.ts'] },
    { method: 'DELETE', path: '/api/cart/items/{id}', fn: 'remove_item', res: 'CartOut', callers: [F + 'cart/cartApi.ts'] },
    { method: 'POST', path: '/api/cart/discount', fn: 'apply_discount_code', req: 'DiscountIn', res: 'CartOut', callers: [F + 'cart/DiscountField.tsx'] },
  ] },
  { id: 'g-orders', name: '/api/orders', side: 'E', handler: 'orders/router.py', endpoints: [
    { method: 'GET', path: '/api/orders', fn: 'list_orders', res: 'OrderList', callers: [F + 'orders/ordersApi.ts'] },
    { method: 'GET', path: '/api/orders/{id}', fn: 'get_order', res: 'OrderOut', callers: [F + 'orders/ordersApi.ts'] },
    { method: 'POST', path: '/api/orders', fn: 'create_order', req: 'OrderIn', res: 'OrderOut', callers: [F + 'checkout/CheckoutPage.tsx'] },
    { method: 'POST', path: '/api/orders/{id}/cancel', fn: 'cancel_order', res: 'OrderOut', callers: [F + 'orders/ordersApi.ts'] },
  ] },
  { id: 'g-users', name: '/api/users', side: 'E', handler: 'users/router.py', endpoints: [
    { method: 'POST', path: '/api/users/login', fn: 'login', req: 'LoginIn', res: 'TokenOut', callers: [F + 'account/usersApi.ts'] },
    { method: 'GET', path: '/api/users/me', fn: 'me', res: 'UserOut', callers: [F + 'account/usersApi.ts', F + 'account/userStore.ts'] },
    { method: 'PUT', path: '/api/users/me/address', fn: 'update_address', req: 'AddressIn', res: 'UserOut', callers: [F + 'checkout/AddressForm.tsx'] },
  ] },
  { id: 'g-payments', name: '/api/payments', side: 'E', handler: 'payments/router.py', endpoints: [
    { method: 'POST', path: '/api/payments', fn: 'start_payment', req: 'PaymentIn', res: 'PaymentOut', callers: [F + 'checkout/paymentsApi.ts'] },
    { method: 'POST', path: '/api/payments/webhook', fn: 'payment_webhook', req: 'WebhookIn', callers: [] },
  ] },
  { id: 'g-admin', name: '/api/admin', side: 'E', handler: 'core/admin.py', endpoints: [
    { method: 'GET', path: '/api/admin/stats', fn: 'admin_stats', res: 'StatsOut', callers: [] },
    { method: 'POST', path: '/api/admin/reindex', fn: 'reindex', callers: [] },
  ] },
];

/** Database entities defined in data-only `models.py` files (path suffixes below the backend root). */
export const ENTITIES: { name: string; file: string; fields: string[]; writers: string[]; readers: string[] }[] = [
  { name: 'Product', file: 'catalog/models.py', fields: ['id:int:pk', 'name:str', 'price:Decimal', 'category_id:int:fk=category.id', 'stock:int'], writers: ['catalog/service.py', 'catalog/importer.py'], readers: ['catalog/search/query.py', 'cart/service.py', 'orders/service.py'] },
  { name: 'Category', file: 'catalog/models.py', fields: ['id:int:pk', 'name:str', 'parent_id:int?:fk=category.id'], writers: ['catalog/service.py'], readers: ['catalog/router.py'] },
  { name: 'Cart', file: 'cart/models.py', fields: ['id:int:pk', 'user_id:int:fk=user.id', 'updated_at:datetime'], writers: ['cart/service.py'], readers: ['orders/service.py'] },
  { name: 'CartItem', file: 'cart/models.py', fields: ['id:int:pk', 'cart_id:int:fk=cart.id', 'product_id:int:fk=product.id', 'qty:int'], writers: ['cart/service.py'], readers: ['cart/totals.py'] },
  { name: 'DiscountCode', file: 'cart/models.py', fields: ['code:str:pk', 'percent:int', 'valid_until:date', 'uses_left:int'], writers: ['cart/discounts.py', 'cart/router.py'], readers: ['cart/service.py'] },
  { name: 'Order', file: 'orders/models.py', fields: ['id:int:pk', 'user_id:int:fk=user.id', 'total:Decimal', 'status:str', 'created_at:datetime'], writers: ['orders/service.py', 'orders/router.py'], readers: ['orders/reports/daily.py', 'payments/ledger.py'] },
  { name: 'OrderLine', file: 'orders/models.py', fields: ['id:int:pk', 'order_id:int:fk=order.id', 'product_id:int:fk=product.id', 'qty:int', 'price:Decimal'], writers: ['orders/service.py'], readers: ['orders/invoices.py'] },
  { name: 'User', file: 'users/models.py', fields: ['id:int:pk', 'email:str', 'password_hash:str', 'created_at:datetime'], writers: ['users/service.py'], readers: ['users/auth.py'] },
  { name: 'Address', file: 'users/models.py', fields: ['id:int:pk', 'user_id:int:fk=user.id', 'street:str', 'city:str', 'zip:str'], writers: ['users/service.py'], readers: ['orders/shipping.py'] },
  { name: 'Payment', file: 'payments/models.py', fields: ['id:int:pk', 'order_id:int:fk=order.id', 'amount:Decimal', 'status:str', 'provider_ref:str?'], writers: ['payments/gateway.py', 'payments/webhooks.py'], readers: ['payments/ledger.py'] },
];

/** Request/response schemas defined in data-only `schemas.py` files (one in a logic file). `?` marks optional. */
export const SCHEMAS: Record<string, { file: string; fields: string[] }> = {
  ProductIn: { file: 'catalog/schemas.py', fields: ['name:str', 'price:Decimal', 'category_id:int', 'stock:int?'] },
  ProductOut: { file: 'catalog/schemas.py', fields: ['id:int', 'name:str', 'price:Decimal', 'in_stock:bool'] },
  ProductList: { file: 'catalog/schemas.py', fields: ['items:list[ProductOut]', 'total:int', 'page:int'] },
  CategoryList: { file: 'catalog/schemas.py', fields: ['items:list[Category]'] },
  CartItemIn: { file: 'cart/schemas.py', fields: ['product_id:int', 'qty:int'] },
  CartOut: { file: 'cart/schemas.py', fields: ['items:list[CartLine]', 'subtotal:Decimal', 'discount:Decimal?', 'total:Decimal'] },
  DiscountIn: { file: 'cart/schemas.py', fields: ['code:str'] },
  OrderIn: { file: 'orders/schemas.py', fields: ['address_id:int', 'payment_method:str', 'note:str?'] },
  OrderOut: { file: 'orders/schemas.py', fields: ['id:int', 'status:str', 'total:Decimal', 'lines:list[OrderLine]'] },
  OrderList: { file: 'orders/schemas.py', fields: ['items:list[OrderOut]', 'total:int'] },
  LoginIn: { file: 'users/schemas.py', fields: ['email:str', 'password:str'] },
  TokenOut: { file: 'users/schemas.py', fields: ['access_token:str', 'expires_in:int'] },
  UserOut: { file: 'users/schemas.py', fields: ['id:int', 'email:str', 'address:Address?'] },
  AddressIn: { file: 'users/schemas.py', fields: ['street:str', 'city:str', 'zip:str'] },
  PaymentIn: { file: 'payments/schemas.py', fields: ['order_id:int', 'method:str'] },
  PaymentOut: { file: 'payments/schemas.py', fields: ['id:int', 'redirect_url:str?', 'status:str'] },
  WebhookIn: { file: 'payments/schemas.py', fields: ['provider_ref:str', 'status:str', 'signature:str'] },
  StatsOut: { file: 'core/admin.py', fields: ['orders_today:int', 'revenue_today:Decimal'] },
};

/** TypeScript type declarations of the frontend (data-only files) and the buildings referencing them. */
export const TYPES: { name: string; file: string; fields: string[]; users: string[] }[] = [
  { name: 'Product', file: 'shared/api/types.ts', fields: ['id:number', 'name:string', 'price:number', 'inStock:boolean', 'imageUrl:string?'],
    users: [F + 'catalog/catalogApi.ts', F + 'catalog/list/ProductListPage.tsx', F + 'catalog/list/ProductTable.tsx', F + 'catalog/detail/ProductPage.tsx', F + 'catalog/detail/Gallery.tsx', F + 'cart/CartLine.tsx'] },
  { name: 'Order', file: 'shared/api/types.ts', fields: ['id:number', 'status:OrderStatus', 'total:number', 'lines:OrderLine[]', 'createdAt:string'],
    users: [F + 'orders/ordersApi.ts', F + 'orders/list/OrdersPage.tsx', F + 'orders/list/OrderTable.tsx', F + 'orders/detail/OrderDetailPage.tsx', F + 'orders/detail/OrderTimeline.tsx', F + 'account/OrderHistory.tsx'] },
  { name: 'CartView', file: 'shared/api/types.ts', fields: ['items:CartLine[]', 'subtotal:number', 'discount:number?', 'total:number'],
    users: [F + 'cart/cartApi.ts', F + 'cart/cartStore.ts', F + 'cart/CartPage.tsx', F + 'cart/CartLine.tsx', F + 'cart/DiscountField.tsx', F + 'checkout/CheckoutPage.tsx'] },
  { name: 'UserProfile', file: 'shared/api/types.ts', fields: ['id:number', 'email:string', 'address:Address?'],
    users: [F + 'account/usersApi.ts', F + 'account/userStore.ts', F + 'account/AccountPage.tsx', F + 'checkout/AddressForm.tsx'] },
  { name: 'ProductFilter', file: 'features/catalog/types.ts', fields: ['query:string?', 'category:number?', 'minPrice:number?', 'maxPrice:number?', 'sort:SortKey'],
    users: [F + 'catalog/list/ProductListPage.tsx', F + 'catalog/list/ProductFilters.tsx', F + 'catalog/list/ProductTable.tsx', F + 'catalog/catalogApi.ts'] },
  { name: 'OrderFilter', file: 'features/orders/list/types.ts', fields: ['status:OrderStatus?', 'from:string?', 'to:string?'],
    users: [F + 'orders/list/OrdersPage.tsx', F + 'orders/list/OrderFilters.tsx', F + 'orders/list/useOrderFilters.ts', F + 'orders/ordersApi.ts'] },
];

const L = 'web/src/layouts/', S = 'web/src/shared/';
/** Imports as [from, to] path suffixes (unique within the shop). */
export const IMPORTS: [string, string][] = [
  // backend
  ['app/main.py', 'catalog/router.py'], ['app/main.py', 'cart/router.py'], ['app/main.py', 'orders/router.py'], ['app/main.py', 'users/router.py'],
  ['app/main.py', 'payments/router.py'], ['app/main.py', 'core/config.py'], ['app/main.py', 'core/logging.py'], ['app/main.py', 'core/middleware.py'],
  ['app/main.py', 'core/scheduler.py'], ['app/deps.py', 'core/db.py'], ['core/db.py', 'core/config.py'],
  ['catalog/router.py', 'catalog/service.py'], ['catalog/router.py', 'core/errors.py'], ['catalog/router.py', 'core/pagination.py'],
  ['catalog/service.py', 'catalog/repository.py'], ['catalog/repository.py', 'core/db.py'], ['catalog/service.py', 'catalog/pricing.py'],
  ['catalog/service.py', 'catalog/images.py'], ['catalog/importer.py', 'catalog/service.py'], ['catalog/search/query.py', 'catalog/search/index.py'],
  ['catalog/search/query.py', 'catalog/search/ranking.py'], ['catalog/router.py', 'catalog/search/query.py'],
  ['cart/router.py', 'cart/service.py'], ['cart/router.py', 'core/errors.py'], ['cart/service.py', 'cart/discounts.py'], ['cart/service.py', 'cart/totals.py'],
  ['cart/service.py', 'cart/validators.py'], ['cart/service.py', 'core/db.py'], ['cart/service.py', 'orders/service.py'], ['cart/expiry.py', 'core/clock.py'],
  ['orders/router.py', 'orders/service.py'], ['orders/router.py', 'core/errors.py'], ['orders/router.py', 'core/pagination.py'],
  ['orders/service.py', 'orders/repository.py'], ['orders/repository.py', 'core/db.py'], ['orders/service.py', 'cart/service.py'],
  ['orders/service.py', 'orders/invoices.py'], ['orders/service.py', 'orders/shipping.py'], ['orders/tasks.py', 'core/clock.py'],
  ['orders/returns.py', 'orders/service.py'], ['orders/reports/daily.py', 'orders/repository.py'], ['orders/reports/exports.py', 'orders/reports/daily.py'],
  ['orders/reports/ledger_sync.py', 'payments/ledger.py'],
  ['users/router.py', 'users/service.py'], ['users/service.py', 'core/db.py'], ['users/auth.py', 'core/security.py'], ['users/sessions.py', 'core/clock.py'],
  ['users/auth.py', 'users/passwords.py'], ['payments/router.py', 'payments/gateway.py'], ['payments/gateway.py', 'orders/service.py'],
  ['payments/gateway.py', 'core/config.py'], ['payments/gateway.py', 'core/logging.py'], ['payments/webhooks.py', 'core/security.py'],
  ['payments/refunds.py', 'payments/gateway.py'], ['core/scheduler.py', 'orders/tasks.py'], ['core/admin.py', 'core/security.py'],
  ['ops/scripts/seed.py', 'core/db.py'],
  // the cart issues refunds directly: closes the cycle payments -> orders -> cart -> payments
  ['cart/service.py', 'payments/refunds.py'],
  // frontend: app shell
  ['src/main.tsx', 'src/App.tsx'], ['src/App.tsx', 'src/router.tsx'], ['src/App.tsx', L + 'Shell.tsx'], ['src/App.tsx', S + 'analytics.ts'], ['src/App.tsx', 'src/i18n.ts'],
  ['src/router.tsx', F + 'orders/list/OrdersPage.tsx'], ['src/router.tsx', F + 'catalog/list/ProductListPage.tsx'], ['src/router.tsx', F + 'cart/CartPage.tsx'],
  ['src/router.tsx', F + 'checkout/CheckoutPage.tsx'], ['src/router.tsx', F + 'account/AccountPage.tsx'],
  [L + 'Shell.tsx', L + 'Header.tsx'], [L + 'Shell.tsx', L + 'Footer.tsx'], [L + 'Header.tsx', S + 'ui/Breadcrumbs.tsx'], [L + 'Shell.tsx', S + 'theme.ts'],
  // frontend: orders feature (list page, its filters and its table as a mini estate)
  [F + 'orders/list/OrdersPage.tsx', F + 'orders/list/OrderFilters.tsx'], [F + 'orders/list/OrdersPage.tsx', F + 'orders/list/OrderTable.tsx'],
  [F + 'orders/list/OrdersPage.tsx', F + 'orders/list/useOrderFilters.ts'], [F + 'orders/list/OrdersPage.tsx', F + 'orders/ordersApi.ts'],
  [F + 'orders/list/OrderTable.tsx', S + 'ui/table/DataTable.tsx'], [F + 'orders/list/OrderTable.tsx', S + 'format.ts'], [F + 'orders/list/OrdersPage.tsx', S + 'ui/Spinner.tsx'],
  [F + 'orders/list/useOrderFilters.ts', S + 'hooks/useDebounce.ts'],
  [F + 'orders/detail/OrderDetailPage.tsx', F + 'orders/detail/OrderTimeline.tsx'], [F + 'orders/detail/OrderDetailPage.tsx', F + 'orders/detail/ReturnForm.tsx'],
  [F + 'orders/detail/OrderDetailPage.tsx', F + 'orders/ordersApi.ts'], [F + 'orders/detail/OrderDetailPage.tsx', S + 'ui/PriceTag.tsx'],
  [F + 'orders/detail/ReturnForm.tsx', S + 'ui/Modal.tsx'], [F + 'orders/detail/ReturnForm.tsx', S + 'ui/Button.tsx'], [F + 'orders/ordersApi.ts', S + 'api/client.ts'],
  // catalog feature
  [F + 'catalog/list/ProductListPage.tsx', F + 'catalog/list/ProductFilters.tsx'], [F + 'catalog/list/ProductListPage.tsx', F + 'catalog/list/ProductTable.tsx'],
  [F + 'catalog/list/ProductListPage.tsx', F + 'catalog/list/SearchBar.tsx'], [F + 'catalog/list/ProductListPage.tsx', F + 'catalog/catalogApi.ts'],
  [F + 'catalog/list/ProductTable.tsx', S + 'ui/table/DataTable.tsx'], [F + 'catalog/list/ProductTable.tsx', S + 'ui/PriceTag.tsx'],
  [F + 'catalog/list/SearchBar.tsx', S + 'hooks/useDebounce.ts'], [F + 'catalog/list/ProductListPage.tsx', S + 'ui/Spinner.tsx'],
  [F + 'catalog/detail/ProductPage.tsx', F + 'catalog/detail/Gallery.tsx'], [F + 'catalog/detail/ProductPage.tsx', F + 'catalog/detail/Reviews.tsx'],
  [F + 'catalog/detail/ProductPage.tsx', S + 'hooks/useFetch.ts'], [F + 'catalog/detail/ProductPage.tsx', S + 'ui/Button.tsx'],
  [F + 'catalog/catalogApi.ts', S + 'api/client.ts'],
  // cart, checkout, account
  [F + 'cart/CartPage.tsx', F + 'cart/CartLine.tsx'], [F + 'cart/CartPage.tsx', F + 'cart/DiscountField.tsx'], [F + 'cart/CartPage.tsx', F + 'cart/cartStore.ts'],
  [F + 'cart/cartStore.ts', F + 'cart/cartApi.ts'], [F + 'cart/DiscountField.tsx', F + 'cart/cartApi.ts'], [F + 'cart/CartLine.tsx', S + 'ui/PriceTag.tsx'],
  [F + 'cart/CartLine.tsx', S + 'format.ts'], [F + 'cart/DiscountField.tsx', S + 'ui/Button.tsx'], [F + 'cart/cartApi.ts', S + 'api/client.ts'],
  [F + 'checkout/CheckoutPage.tsx', F + 'checkout/AddressForm.tsx'], [F + 'checkout/CheckoutPage.tsx', F + 'checkout/PaymentForm.tsx'],
  [F + 'checkout/PaymentForm.tsx', F + 'checkout/paymentsApi.ts'], [F + 'checkout/CheckoutPage.tsx', S + 'ui/Button.tsx'], [F + 'checkout/CheckoutPage.tsx', S + 'ui/Modal.tsx'],
  [F + 'checkout/CheckoutPage.tsx', S + 'ui/Spinner.tsx'], [F + 'checkout/CheckoutPage.tsx', S + 'analytics.ts'], [F + 'checkout/CheckoutPage.tsx', F + 'cart/cartStore.ts'],
  [F + 'checkout/paymentsApi.ts', S + 'api/client.ts'], [F + 'checkout/CheckoutPage.tsx', S + 'api/errors.ts'],
  [F + 'account/AccountPage.tsx', F + 'account/OrderHistory.tsx'], [F + 'account/AccountPage.tsx', F + 'account/userStore.ts'],
  [F + 'account/LoginPage.tsx', F + 'account/usersApi.ts'], [F + 'account/userStore.ts', F + 'account/usersApi.ts'],
  [F + 'account/OrderHistory.tsx', S + 'ui/table/DataTable.tsx'], [F + 'account/LoginPage.tsx', S + 'ui/Button.tsx'], [F + 'account/AccountPage.tsx', S + 'ui/Modal.tsx'],
  [F + 'account/AccountPage.tsx', S + 'hooks/useFetch.ts'], [F + 'account/usersApi.ts', S + 'api/client.ts'],
  // inside the shared quarter
  [S + 'ui/table/DataTable.tsx', S + 'ui/table/TableHeader.tsx'], [S + 'ui/table/DataTable.tsx', S + 'ui/table/Pager.tsx'],
  [S + 'ui/table/Pager.tsx', S + 'ui/Button.tsx'], [S + 'ui/PriceTag.tsx', S + 'format.ts'], [S + 'api/client.ts', S + 'api/errors.ts'],
  [S + 'hooks/useFetch.ts', S + 'api/client.ts'],
  // shared code reaching up into a feature (an upward import)
  [S + 'analytics.ts', F + 'cart/cartStore.ts'],
];

/** Props (or parameters) of the main export of some files; the rest gets generic ones (fixtureSource.ts). */
export const PROPS: Record<string, string[]> = {
  'shared/ui/table/DataTable.tsx': ['columns:Column<T>[]', 'rows:T[]', 'rowKey:(row: T) => string', 'onSort?:(key: string) => void', 'pageSize?:number', 'empty?:ReactNode'],
  'shared/ui/table/TableHeader.tsx': ['columns:Column[]', 'sort?:SortState', 'onSort?:(key: string) => void'],
  'shared/ui/table/Pager.tsx': ['page:number', 'pages:number', 'onPage:(page: number) => void'],
  'shared/ui/Button.tsx': ['label:string', 'onClick:() => void', "variant?:'primary' | 'ghost'", 'disabled?:boolean', 'icon?:IconName'],
  'shared/ui/Modal.tsx': ['open:boolean', 'title:string', 'onClose:() => void', 'children:ReactNode'],
  'shared/ui/Spinner.tsx': ['size?:number', 'label?:string'],
  'shared/ui/PriceTag.tsx': ['amount:number', 'currency?:string', 'strike?:boolean'],
  'orders/list/OrderTable.tsx': ['orders:Order[]', 'onOpen:(id: number) => void', 'loading?:boolean'],
  'orders/list/OrderFilters.tsx': ['value:OrderFilter', 'onChange:(f: OrderFilter) => void'],
  'catalog/list/ProductTable.tsx': ['products:Product[]', 'filter:ProductFilter', 'onAdd:(id: number) => void'],
  'catalog/list/ProductFilters.tsx': ['value:ProductFilter', 'onChange:(f: ProductFilter) => void'],
  'cart/DiscountField.tsx': ['cartId:number', 'onApplied?:(cart: CartView) => void'],
  'cart/CartLine.tsx': ['line:CartLine', 'onQty:(qty: number) => void', 'onRemove:() => void'],
  'checkout/AddressForm.tsx': ['initial?:Address', 'onSubmit:(a: AddressIn) => void'],
  'checkout/PaymentForm.tsx': ['orderId:number', 'methods:string[]'],
  'shared/hooks/useDebounce.ts': ['value:T', 'delayMs?:number'],
  'shared/hooks/useFetch.ts': ['url:string', 'deps?:unknown[]'],
  'cart/service.py': ['cart_id:int', 'user:User', 'db:Session'],
  'orders/service.py': ['order_in:OrderIn', 'user:User', 'db:Session'],
  'core/db.py': ['url:str', 'pool_size:int?'],
};
