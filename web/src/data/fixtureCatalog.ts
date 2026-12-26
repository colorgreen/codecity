// Invented shop application used by fixture mode. Every name here is made up.
import type { BuildingKind } from '../types';

export interface FileSpec { path: string; kind?: BuildingKind; nloc?: number; functions?: number; maxCc?: number; churn?: number }
export interface DistrictSpec { name: string; files: (string | FileSpec)[] }
export interface CitySpec { id: string; name: string; role: 'backend' | 'frontend' | 'infra'; stack: string; districts: DistrictSpec[] }

const filler = (dir: string, names: string[], ext: string) => names.map((n) => `${dir}/${n}.${ext}`);

export const CITIES: CitySpec[] = [
  {
    id: 'c-api', name: 'Zaplecze', role: 'backend', stack: 'python', districts: [
      { name: 'katalog', files: ['api/app/catalog/models.py', 'api/app/catalog/router.py', 'api/app/catalog/schemas.py',
        'api/app/catalog/service.py', { path: 'api/app/catalog/search.py', nloc: 520, functions: 19, maxCc: 9, churn: 3 },
        { path: 'api/app/catalog/importer.py', kind: 'integration' }, { path: 'api/app/catalog/repository.py' },
        ...filler('api/app/catalog', ['images', 'pricing', 'filters', 'cache'], 'py')] },
      { name: 'koszyk', files: ['api/app/cart/models.py', 'api/app/cart/router.py', 'api/app/cart/schemas.py',
        { path: 'api/app/cart/service.py', nloc: 310, functions: 14, maxCc: 11, churn: 14 },
        { path: 'api/app/cart/discounts.py', nloc: 180, functions: 8, maxCc: 14, churn: 9 },
        ...filler('api/app/cart', ['validators', 'totals', 'expiry'], 'py')] },
      { name: 'zamówienia', files: ['api/app/orders/models.py', 'api/app/orders/router.py', 'api/app/orders/schemas.py',
        { path: 'api/app/orders/service.py', nloc: 460, functions: 21, maxCc: 17, churn: 11 },
        { path: 'api/app/orders/repository.py', nloc: 210 }, { path: 'api/app/orders/tasks.py', kind: 'job' },
        ...filler('api/app/orders', ['invoices', 'shipping', 'events', 'returns', 'reports', 'exports'], 'py')] },
      { name: 'konta', files: ['api/app/users/models.py', 'api/app/users/router.py', 'api/app/users/schemas.py',
        { path: 'api/app/users/auth.py', kind: 'security' }, 'api/app/users/service.py',
        ...filler('api/app/users', ['passwords', 'sessions', 'notifications', 'avatars'], 'py')] },
      { name: 'płatności', files: ['api/app/payments/models.py', 'api/app/payments/router.py', 'api/app/payments/schemas.py',
        { path: 'api/app/payments/gateway.py', kind: 'integration', nloc: 240 }, { path: 'api/app/payments/webhooks.py', kind: 'integration' },
        ...filler('api/app/payments', ['refunds', 'ledger', 'currency'], 'py')] },
      { name: 'rdzeń', files: [{ path: 'api/app/main.py', kind: 'entry', functions: 6 },
        { path: 'api/app/core/config.py', kind: 'config' }, { path: 'api/app/core/db.py', kind: 'repository' },
        { path: 'api/app/core/security.py', kind: 'security' }, { path: 'api/app/core/admin.py', kind: 'controller' },
        { path: 'api/app/core/deps.py', kind: 'config' }, { path: 'api/app/core/scheduler.py', kind: 'job', nloc: 140 },
        ...filler('api/app/core', ['errors', 'logging', 'middleware', 'pagination', 'clock'], 'py')] },
    ],
  },
  {
    id: 'c-web', name: 'Witryna', role: 'frontend', stack: 'typescript', districts: [
      { name: 'strony', files: [...filler('web/src/pages', ['HomePage', 'ProductPage', 'CartPage', 'OrdersPage',
        'AccountPage', 'LoginPage', 'SearchPage'], 'tsx'),
        { path: 'web/src/pages/CheckoutPage.tsx', nloc: 290, functions: 12, maxCc: 12, churn: 8 }] },
      { name: 'komponenty', files: filler('web/src/components', ['ProductCard', 'CartLine', 'PriceTag', 'Header', 'Footer',
        'SearchBar', 'Pagination', 'AddressForm', 'PaymentForm', 'DiscountField', 'OrderRow', 'Modal', 'Button',
        'Spinner', 'Rating', 'Breadcrumbs'], 'tsx') },
      { name: 'klient API', files: [{ path: 'web/src/api/client.ts', kind: 'client', nloc: 160 }, { path: 'web/src/api/types.ts', kind: 'types', nloc: 220 },
        ...filler('web/src/api', ['products', 'cart', 'orders', 'users', 'payments'], 'ts')] },
      { name: 'stan', files: filler('web/src/store', ['cartStore', 'userStore', 'orderStore', 'uiStore'], 'ts') },
      { name: 'haki', files: [...filler('web/src/hooks', ['useCart', 'useDebounce', 'useUser'], 'ts'), { path: 'web/src/layouts/Shell.tsx', kind: 'layout' }] },
      { name: 'podstawy', files: [{ path: 'web/src/main.tsx', kind: 'entry' }, { path: 'web/src/App.tsx', kind: 'layout', nloc: 120 },
        { path: 'web/src/router.tsx', kind: 'layout' }, { path: 'web/src/i18n.ts', kind: 'config' },
        'web/src/format.ts', 'web/src/theme.ts', 'web/src/analytics.ts'] },
    ],
  },
  {
    id: 'c-ops', name: 'Warownia', role: 'infra', stack: 'docker', districts: [
      { name: 'wdrożenie', files: [{ path: 'ops/Dockerfile', kind: 'infra' }, 'ops/compose.yml', 'ops/nginx.conf',
        'ops/deploy.sh'] },
      { name: 'utrzymanie', files: ['ops/backup.sh', 'ops/monitoring.yml', 'ops/alerts.yml',
        { path: 'ops/scripts/seed.py', kind: 'other' }] },
    ],
  },
];

export interface EndpointSpec { method: string; path: string; fn: string; req?: string; res?: string; callers: string[] }
export interface GateSpec { id: string; name: string; side: 'N' | 'E' | 'S' | 'W'; handler: string; endpoints: EndpointSpec[] }

const W = 'web/src/';
export const GATES: GateSpec[] = [
  { id: 'g-products', name: '/api/products', side: 'E', handler: 'api/app/catalog/router.py', endpoints: [
    { method: 'GET', path: '/api/products', fn: 'list_products', res: 'ProductList', callers: [W + 'api/products.ts', W + 'pages/SearchPage.tsx'] },
    { method: 'GET', path: '/api/products/{id}', fn: 'get_product', res: 'ProductOut', callers: [W + 'api/products.ts'] },
    { method: 'POST', path: '/api/products', fn: 'create_product', req: 'ProductIn', res: 'ProductOut', callers: [] },
    { method: 'GET', path: '/api/categories', fn: 'list_categories', res: 'CategoryList', callers: [W + 'components/Header.tsx'] },
  ] },
  { id: 'g-cart', name: '/api/cart', side: 'E', handler: 'api/app/cart/router.py', endpoints: [
    { method: 'GET', path: '/api/cart', fn: 'get_cart', res: 'CartOut', callers: [W + 'api/cart.ts', W + 'store/cartStore.ts'] },
    { method: 'POST', path: '/api/cart/items', fn: 'add_item', req: 'CartItemIn', res: 'CartOut', callers: [W + 'api/cart.ts'] },
    { method: 'DELETE', path: '/api/cart/items/{id}', fn: 'remove_item', res: 'CartOut', callers: [W + 'api/cart.ts'] },
    { method: 'POST', path: '/api/cart/discount', fn: 'apply_discount_code', req: 'DiscountIn', res: 'CartOut', callers: [W + 'components/DiscountField.tsx'] },
  ] },
  { id: 'g-orders', name: '/api/orders', side: 'E', handler: 'api/app/orders/router.py', endpoints: [
    { method: 'GET', path: '/api/orders', fn: 'list_orders', res: 'OrderList', callers: [W + 'api/orders.ts'] },
    { method: 'GET', path: '/api/orders/{id}', fn: 'get_order', res: 'OrderOut', callers: [W + 'api/orders.ts'] },
    { method: 'POST', path: '/api/orders', fn: 'create_order', req: 'OrderIn', res: 'OrderOut', callers: [W + 'pages/CheckoutPage.tsx'] },
    { method: 'POST', path: '/api/orders/{id}/cancel', fn: 'cancel_order', res: 'OrderOut', callers: [W + 'api/orders.ts'] },
  ] },
  { id: 'g-users', name: '/api/users', side: 'S', handler: 'api/app/users/router.py', endpoints: [
    { method: 'POST', path: '/api/users/login', fn: 'login', req: 'LoginIn', res: 'TokenOut', callers: [W + 'api/users.ts'] },
    { method: 'GET', path: '/api/users/me', fn: 'me', res: 'UserOut', callers: [W + 'api/users.ts', W + 'store/userStore.ts'] },
    { method: 'PUT', path: '/api/users/me/address', fn: 'update_address', req: 'AddressIn', res: 'UserOut', callers: [W + 'components/AddressForm.tsx'] },
  ] },
  { id: 'g-payments', name: '/api/payments', side: 'S', handler: 'api/app/payments/router.py', endpoints: [
    { method: 'POST', path: '/api/payments', fn: 'start_payment', req: 'PaymentIn', res: 'PaymentOut', callers: [W + 'components/PaymentForm.tsx'] },
    { method: 'POST', path: '/api/payments/webhook', fn: 'payment_webhook', req: 'WebhookIn', callers: [] },
  ] },
  { id: 'g-admin', name: '/api/admin', side: 'N', handler: 'api/app/core/admin.py', endpoints: [
    { method: 'GET', path: '/api/admin/stats', fn: 'admin_stats', res: 'StatsOut', callers: [] },
    { method: 'POST', path: '/api/admin/reindex', fn: 'reindex', callers: [] },
  ] },
];

export const ENTITIES: { name: string; file: string; fields: string[]; writers: string[]; readers: string[] }[] = [
  { name: 'Product', file: 'catalog/models.py', fields: ['id:int:pk', 'name:str', 'price:Decimal', 'category_id:int:fk', 'stock:int'], writers: ['catalog/service.py', 'catalog/importer.py'], readers: ['catalog/search.py', 'cart/service.py', 'orders/service.py'] },
  { name: 'Category', file: 'catalog/models.py', fields: ['id:int:pk', 'name:str', 'parent_id:int:fk'], writers: ['catalog/service.py'], readers: ['catalog/router.py'] },
  { name: 'Cart', file: 'cart/models.py', fields: ['id:int:pk', 'user_id:int:fk', 'updated_at:datetime'], writers: ['cart/service.py'], readers: ['orders/service.py'] },
  { name: 'CartItem', file: 'cart/models.py', fields: ['id:int:pk', 'cart_id:int:fk', 'product_id:int:fk', 'qty:int'], writers: ['cart/service.py'], readers: ['cart/totals.py'] },
  { name: 'DiscountCode', file: 'cart/models.py', fields: ['code:str:pk', 'percent:int', 'valid_until:date', 'uses_left:int'], writers: ['cart/discounts.py', 'cart/router.py'], readers: ['cart/service.py'] },
  { name: 'Order', file: 'orders/models.py', fields: ['id:int:pk', 'user_id:int:fk', 'total:Decimal', 'status:str', 'created_at:datetime'], writers: ['orders/service.py', 'orders/router.py'], readers: ['orders/reports.py', 'payments/ledger.py'] },
  { name: 'OrderLine', file: 'orders/models.py', fields: ['id:int:pk', 'order_id:int:fk', 'product_id:int:fk', 'qty:int', 'price:Decimal'], writers: ['orders/service.py'], readers: ['orders/invoices.py'] },
  { name: 'User', file: 'users/models.py', fields: ['id:int:pk', 'email:str', 'password_hash:str', 'created_at:datetime'], writers: ['users/service.py'], readers: ['users/auth.py'] },
  { name: 'Address', file: 'users/models.py', fields: ['id:int:pk', 'user_id:int:fk', 'street:str', 'city:str', 'zip:str'], writers: ['users/service.py'], readers: ['orders/shipping.py'] },
  { name: 'Payment', file: 'payments/models.py', fields: ['id:int:pk', 'order_id:int:fk', 'amount:Decimal', 'status:str', 'provider_ref:str'], writers: ['payments/gateway.py', 'payments/webhooks.py'], readers: ['payments/ledger.py'] },
];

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

/** Imports as [from, to] path suffixes. */
export const IMPORTS: [string, string][] = [
  ['catalog/router.py', 'catalog/service.py'], ['catalog/service.py', 'catalog/models.py'], ['catalog/search.py', 'catalog/models.py'],
  ['cart/router.py', 'cart/service.py'], ['cart/service.py', 'cart/models.py'], ['cart/service.py', 'cart/discounts.py'],
  ['cart/discounts.py', 'cart/models.py'], ['cart/router.py', 'cart/models.py'], ['cart/service.py', 'orders/service.py'],
  ['orders/router.py', 'orders/service.py'], ['orders/service.py', 'orders/models.py'], ['orders/service.py', 'cart/service.py'],
  ['orders/router.py', 'orders/models.py'], ['payments/router.py', 'payments/gateway.py'], ['payments/gateway.py', 'orders/service.py'],
  ['users/router.py', 'users/service.py'], ['users/service.py', 'users/models.py'], ['users/auth.py', 'core/security.py'],
  ['catalog/service.py', 'core/db.py'], ['cart/service.py', 'core/db.py'], ['orders/service.py', 'core/db.py'],
  ['users/service.py', 'core/db.py'], ['app/main.py', 'catalog/router.py'], ['app/main.py', 'cart/router.py'],
  ['app/main.py', 'orders/router.py'], ['app/main.py', 'users/router.py'], ['app/main.py', 'payments/router.py'],
  ['app/main.py', 'core/config.py'], ['core/db.py', 'core/config.py'],
  ['pages/CartPage.tsx', 'components/CartLine.tsx'], ['pages/CartPage.tsx', 'components/DiscountField.tsx'],
  ['pages/CartPage.tsx', 'store/cartStore.ts'], ['pages/ProductPage.tsx', 'components/ProductCard.tsx'],
  ['pages/CheckoutPage.tsx', 'components/AddressForm.tsx'], ['pages/CheckoutPage.tsx', 'components/PaymentForm.tsx'],
  ['store/cartStore.ts', 'api/cart.ts'], ['api/cart.ts', 'api/client.ts'], ['api/products.ts', 'api/client.ts'],
  ['api/orders.ts', 'api/client.ts'], ['api/users.ts', 'api/client.ts'], ['components/DiscountField.tsx', 'api/cart.ts'],
  ['src/main.tsx', 'src/router.tsx'], ['src/router.tsx', 'pages/HomePage.tsx'], ['components/PriceTag.tsx', 'src/format.ts'],
  ['scripts/seed.py', 'core/db.py'],
];
