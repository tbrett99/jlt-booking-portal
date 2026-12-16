import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import TaskFormDialog from '@/pages/admin/TaskFormDialog';
import { FlightRequestForm } from '@/components/FlightRequestForm';

const mocks = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), flight: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/trpc', () => ({ trpc: {
  tasks: { create: { useMutation: () => ({ mutate: mocks.create, isPending: false }) }, update: { useMutation: () => ({ mutate: mocks.update, isPending: false }) } },
  bookings: { quickSearch: { useQuery: () => ({ data: [], isFetching: false }) } },
  flightRequests: { create: { useMutation: () => ({ mutate: mocks.flight, isPending: false }) } },
  useUtils: () => ({ flightRequests: { byBooking: { invalidate: vi.fn() }, myRequests: { invalidate: vi.fn() } } }),
} }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: mocks.toast } }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => { vi.clearAllMocks(); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function mount(node: React.ReactNode) { await act(async () => root.render(node)); }
async function click(button: HTMLElement) { await act(async () => button.click()); }
function button(text: string) { const result = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent?.trim() === text); expect(result).toBeTruthy(); return result!; }
async function fill(input: HTMLInputElement, value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
}
async function choose(trigger: HTMLElement, label: string) {
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.trim() === label);
  expect(option).toBeTruthy(); await click(option!);
}

describe('actual shared dialogs in the pale-teal trial', () => {
  it('keeps the task edit draft and existing linked-booking payload', async () => {
    await mount(<TaskFormDialog open onClose={vi.fn()} onSaved={vi.fn()} adminUsers={[{ id: 47, name: 'Example admin' }]} initial={{ id: 81, title: 'Chase example supplier', description: 'Existing draft', priority: 'high', assigneeId: 47, dueDate: new Date('2026-12-16T00:00:00Z'), linkedType: 'booking', linkedId: 92001, linkedBookingLabel: 'Example booking' }} />);
    expect(document.querySelector('[role="dialog"]')?.className).toContain('portal-panel');
    expect(document.querySelector('textarea')?.value).toBe('Existing draft');
    await click(button('Save changes'));
    expect(mocks.update).toHaveBeenCalledWith({ id: 81, title: 'Chase example supplier', description: 'Existing draft', priority: 'high', assigneeId: 47, dueDate: new Date('2026-12-16T00:00:00Z'), recurrenceRule: 'none', recurrenceInterval: 1, linkedType: 'booking', linkedId: 92001 });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('keeps a new task disabled until its title is entered and retains the locked booking', async () => {
    await mount(<TaskFormDialog open onClose={vi.fn()} onSaved={vi.fn()} adminUsers={[]} defaultAssigneeId={47} prefillBooking={{ id: 92001, label: 'Example booking' }} />);
    expect(button('Create task').disabled).toBe(true);
    expect(document.querySelector('button[title="Remove booking link"]')).toBeNull();
    await fill(document.querySelector<HTMLInputElement>('input[placeholder="e.g. Chase supplier for invoice"]')!, '  Example action  ');
    await click(button('Create task'));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Example action', assigneeId: 47, linkedType: 'booking', linkedId: 92001 }));
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it('retains flight request validation without a submission', async () => {
    await mount(<FlightRequestForm open onOpenChange={vi.fn()} bookingId={92001} clientName="Example traveller" />);
    expect(document.querySelector('[role="dialog"]')?.className).toContain('overflow-y-auto');
    expect(button('Submit Request').disabled).toBe(true);
    await choose(document.getElementById('requestType')!, 'Ticketing');
    expect(document.getElementById('primary-pnr')).toBeTruthy();
    await click(button('Submit Request'));
    expect(mocks.toast).toHaveBeenCalledWith('Please fill in all required fields.');
    expect(mocks.flight).not.toHaveBeenCalled();
  });
  it('retains the paired flight request fields and original numeric/date payload', async () => {
    await mount(<FlightRequestForm open onOpenChange={vi.fn()} bookingId={92001} clientName="Example traveller" />);
    await choose(document.getElementById('requestType')!, 'Ticketing & Cancellation (Both)');
    await act(async () => document.getElementById('supplier')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    const supplierOption = document.querySelector<HTMLElement>('[role="option"]')!;
    const supplier = supplierOption.textContent!.trim(); await click(supplierOption);
    for (const [id, value] of [['ticketing-pnr', 'abc123'], ['ticketing-dep', '2027-01-20'], ['ticketing-deadline', '2027-01-10'], ['flightCost', '125.50'], ['cancellation-pnr', 'xyz789'], ['cancellation-dep', '2027-02-20'], ['cancellation-deadline', '2027-02-10'], ['cancellationFlightCost', '75.25']]) await fill(document.getElementById(id) as HTMLInputElement, value);
    // happy-dom falsely rejects decimal step="0.01" amounts. Exercise the real
    // React submit/validation path; production native constraints stay untouched.
    await act(async () => document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(mocks.toast.mock.calls).toEqual([]);
    expect(mocks.flight).toHaveBeenCalledWith({ bookingId: 92001, requestType: 'both', supplier, pnr: 'ABC123', departureDate: new Date('2027-01-20'), ticketingDeadline: new Date('2027-01-10'), flightCost: 125.5, cancellationPnr: 'XYZ789', cancellationDepartureDate: new Date('2027-02-20'), cancellationTicketingDeadline: new Date('2027-02-10'), cancellationFlightCost: 75.25 });
  });
});
