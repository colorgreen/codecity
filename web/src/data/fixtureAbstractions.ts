// Abstractions of the fixture shop (docs/contract.md "Abstractions"), as a server would find them: a payment port
// (Protocol, one structural implementation, used from two other estates), an exporter strategy with a registry, a
// family of cart rules without an interface, a repository base class with one subclass and a frontend API client
// interface given as object literals. Every role and style is visible in the default view.
import type { Abstraction, AbstractionImpl, Building } from '../types';

type ByPath = (p: string) => Building | undefined;

export function fixtureAbstractions(byPath: ByPath): Abstraction[] {
  const id = (p: string) => byPath(p)?.id ?? null;
  const ids = (ps: string[]) => ps.map((p) => byPath(p)?.id).filter((x): x is string => !!x);
  const impl = (p: string, name: string, structural = false): AbstractionImpl => ({ buildingId: id(p), name, path: byPath(p)?.path ?? p, structural });
  const ab = (a: Omit<Abstraction, 'buildingId' | 'path' | 'registryBuildingId'> & { at: string; registry?: string }): Abstraction => {
    const { at, registry, ...rest } = a;
    return { ...rest, buildingId: id(at), path: byPath(at)?.path ?? at, registryBuildingId: registry ? id(registry) : null };
  };
  return [
    ab({ id: 'ab-pay', name: 'PaymentGateway', kind: 'protocol', role: 'port', at: 'payments/gateway.py', line: 12, methods: ['charge', 'refund'],
      implementations: [impl('payments/gateway.py', 'PayuGateway', true), impl('payments/refunds.py', 'ManualRefunds', true)],
      users: ids(['orders/service.py', 'cart/service.py', 'payments/webhooks.py']) }),
    ab({ id: 'ab-exp', name: 'Exporter', kind: 'abstract', role: 'strategy', at: 'orders/reports/exports.py', line: 8, methods: ['rows', 'write'],
      implementations: [impl('orders/reports/daily.py', 'DailyCsv'), impl('orders/reports/ledger_sync.py', 'LedgerSync')],
      users: ids(['orders/tasks.py']), registry: 'orders/tasks.py' }),
    ab({ id: 'ab-rules', name: 'cart rules', kind: 'family', role: 'strategy', at: 'cart/discounts.py', line: 20, methods: ['applies', 'apply'],
      implementations: [impl('cart/totals.py', 'totals'), impl('cart/validators.py', 'validators'), impl('cart/expiry.py', 'expiry')],
      users: ids(['cart/service.py']), registry: 'cart/discounts.py' }),
    ab({ id: 'ab-repo', name: 'Repository', kind: 'abstract', role: 'base', at: 'core/db.py', line: 30, methods: ['get', 'add'],
      implementations: [impl('catalog/repository.py', 'ProductRepository')], users: ids(['catalog/service.py']) }),
    ab({ id: 'ab-api', name: 'ApiClient', kind: 'interface', role: 'strategy', at: 'shared/api/client.ts', line: 4, methods: ['get', 'post'],
      implementations: [impl('features/orders/ordersApi.ts', 'ordersApi'), impl('features/catalog/catalogApi.ts', 'catalogApi'), impl('features/cart/cartApi.ts', 'cartApi')],
      users: ids(['shared/hooks/useFetch.ts']) }),
  ];
}
