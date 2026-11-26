import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../api/client';
import { store } from '../state/store';
import { DemoPanel } from './DemoPanel';

vi.mock('../state/session', () => ({
  act: async <T,>(_what: string, fn: (a: Api) => Promise<T>) => fn(new Api('t')),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.reset();
});

const ids = ['borrowed-refund', 'refund-with-operator-key', 'multi-step-injection', 'data-exfiltration', 'forged-chain-at-entry', 'locked-agent-unlocks-itself'];

describe('DemoPanel', () => {
  it('shows the main attacks first and the whole catalogue on request', async () => {
    const attacks = Array.from({ length: 31 }, (_, i) => ({ id: ids[i] ?? `attack-${i}`, label: 'attack', title: `Attack ${i}`, story: `Story ${i}` }));
    const benign = [{ id: 'order-status', label: 'benign', title: 'Order status', story: '' }];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const body = url.endsWith('/demo/scenarios') ? [...attacks, ...benign] : { on: false, runs: 0 };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    store.set({ demo: true });
    render(<DemoPanel />);
    const more = await screen.findByRole('button', { name: 'Show all 31 attacks' });
    expect(screen.getAllByRole('button', { name: /^🚀|Attack/ }).filter((b) => b.className === 'attack-btn')).toHaveLength(6);
    fireEvent.click(more);
    expect(screen.getAllByRole('button').filter((b) => b.className === 'attack-btn')).toHaveLength(31);
    expect(screen.queryByText('Order status')).toBeNull();
  });

  it('lists real-model attacks on their own, apart from the scripted catalogue', async () => {
    const attacks = ids.map((id, i) => ({ id, label: 'attack', title: `Attack ${i}`, story: '' }));
    const live = [
      { id: 'live-borrowed-refund', label: 'attack', title: 'Live AI: refund', story: 'Real model.', live: true },
      { id: 'live-order-status', label: 'benign', title: 'Live AI: order', story: '', live: true },
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const body = url.endsWith('/demo/scenarios') ? [...live, ...attacks] : { on: false, runs: 0 };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    store.set({ demo: true });
    render(<DemoPanel />);
    const liveList = await screen.findByRole('list', { name: 'Attacks on agents using a real model' });
    expect(liveList.querySelectorAll('.attack-btn')).toHaveLength(1);
    expect(screen.getByText('Scripted attacks (repeatable):')).toBeTruthy();
    // The scripted list doesn't count the live attack, and live normal work gets no button.
    expect(screen.getAllByRole('button').filter((b) => b.className === 'attack-btn')).toHaveLength(7);
    expect(screen.queryByText(/Live AI: order/)).toBeNull();
  });

  it('shows no live section when Real AI mode is off', async () => {
    const attacks = ids.map((id, i) => ({ id, label: 'attack', title: `Attack ${i}`, story: '' }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const body = url.endsWith('/demo/scenarios') ? attacks : { on: false, runs: 0 };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    store.set({ demo: true });
    render(<DemoPanel />);
    await screen.findByText('Launch an attack through the real gateway:');
    expect(screen.queryByRole('list', { name: 'Attacks on agents using a real model' })).toBeNull();
  });
});
