import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { peso, fmtDate, PAYMENT_METHOD_LABEL } from '../constants';
import { Spinner, Button } from '../components';

// Printable Statement of Account for a single project / job order.
export default function SOA() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [project, setProject] = useState(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    api.get(`/projects/${id}`).then(setProject).catch(() => setNotFound(true));
  }, [id]);

  if (notFound) return <div className="text-gray-400 py-12 text-center">Could not load this statement.</div>;
  if (!project) return <Spinner />;

  const payments = project.payments || [];
  const total = Number(project.total_amount || 0);
  const deliveryFee = Number(project.delivery_fee || 0);
  const itemsSubtotal = (project.items || []).reduce((a, it) => a + Number(it.line_total || 0), 0);
  const paid = Number(project.total_paid || 0);
  const balance = Number(project.balance != null ? project.balance : total - paid);
  const customer = project.customer_company || project.customer_name || '—';
  const confirmed = !['inquiry', 'quotation'].includes(project.status);

  return (
    <div className="max-w-3xl mx-auto">
      {/* Toolbar — hidden when printing */}
      <div className="flex items-center justify-between mb-4 print:hidden">
        <button onClick={() => navigate(-1)} className="text-sm text-gray-500 hover:text-navy">← Back</button>
        <Button variant="gold" onClick={() => window.print()}>🖨️ Print / Save as PDF</Button>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-8 print:border-0 print:p-0">
        {/* Letterhead */}
        <div className="flex items-start justify-between gap-4 border-b-2 border-navy pb-5 mb-6">
          <div className="flex items-center gap-3">
            <div className="h-12 w-12 rounded-xl bg-navy text-gold font-extrabold flex items-center justify-center text-lg">EFS</div>
            <div>
              <div className="text-xl font-extrabold text-navy leading-tight">EFS Garments</div>
              <div className="text-gray-500 text-xs">Garments Manufacturing</div>
            </div>
          </div>
          <div className="text-right">
            <div className="text-lg font-extrabold text-navy tracking-wide">STATEMENT OF ACCOUNT</div>
            <div className="text-xs text-gray-500 mt-1">Issued: {fmtDate(new Date().toISOString())}</div>
          </div>
        </div>

        {/* Bill-to + job order meta */}
        <div className="grid grid-cols-2 gap-6 mb-6 text-sm">
          <div>
            <div className="text-xs text-gray-400 uppercase tracking-wide mb-1">Billed To</div>
            <div className="font-bold text-navy">{customer}</div>
            {project.customer_company && project.customer_name && (
              <div className="text-gray-600">{project.customer_name}</div>
            )}
            {project.customer_contact && <div className="text-gray-600">{project.customer_contact}</div>}
          </div>
          <div className="text-right">
            <div className="flex justify-between gap-4"><span className="text-gray-400">Job Order</span><span className="font-bold text-navy">{project.job_order_number}</span></div>
            {project.project_name && <div className="flex justify-between gap-4"><span className="text-gray-400">Project</span><span className="text-gray-700 text-right">{project.project_name}</span></div>}
            <div className="flex justify-between gap-4"><span className="text-gray-400">Order Date</span><span className="text-gray-700">{fmtDate(project.created_at)}</span></div>
          </div>
        </div>

        {/* Charges / line items */}
        <table className="w-full text-sm mb-6">
          <thead>
            <tr className="bg-navy text-white text-left">
              <th className="px-3 py-2 font-semibold">Description</th>
              <th className="px-3 py-2 font-semibold text-right">Qty</th>
              <th className="px-3 py-2 font-semibold text-right">Unit Price</th>
              <th className="px-3 py-2 font-semibold text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {project.items.map((it, i) => (
              <tr key={i}>
                <td className="px-3 py-2">{it.description || project.project_name || '—'}</td>
                <td className="px-3 py-2 text-right">{it.quantity}</td>
                <td className="px-3 py-2 text-right">{peso(it.unit_price)}</td>
                <td className="px-3 py-2 text-right font-medium text-navy">{peso(it.line_total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {deliveryFee > 0 && (
              <>
                <tr className="text-gray-500"><td className="px-3 py-2" colSpan={3}>Subtotal</td><td className="px-3 py-2 text-right">{peso(itemsSubtotal)}</td></tr>
                <tr className="text-gray-500"><td className="px-3 py-2" colSpan={3}>🚚 Delivery fee</td><td className="px-3 py-2 text-right">+ {peso(deliveryFee)}</td></tr>
              </>
            )}
            <tr className="border-t-2 border-gray-300 font-bold text-navy">
              <td className="px-3 py-2" colSpan={3}>Total Amount Due</td>
              <td className="px-3 py-2 text-right">{peso(total)}</td>
            </tr>
          </tfoot>
        </table>

        {/* Payments received */}
        <div className="mb-6">
          <div className="text-xs text-gray-400 uppercase tracking-wide mb-2">Payments Received</div>
          {!confirmed ? (
            <p className="text-sm text-gray-500">This order is not yet confirmed — no payments recorded.</p>
          ) : payments.length === 0 ? (
            <p className="text-sm text-gray-500">No payments received yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-cloud text-left text-gray-600">
                  <th className="px-3 py-2 font-semibold">Date</th>
                  <th className="px-3 py-2 font-semibold">Method</th>
                  <th className="px-3 py-2 font-semibold">Reference</th>
                  <th className="px-3 py-2 font-semibold text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {payments.map((pay) => (
                  <tr key={pay.id}>
                    <td className="px-3 py-2">{fmtDate(pay.paid_on)}</td>
                    <td className="px-3 py-2">{PAYMENT_METHOD_LABEL[pay.method] || pay.method}</td>
                    <td className="px-3 py-2 text-gray-500">{pay.reference || '—'}</td>
                    <td className="px-3 py-2 text-right font-medium text-emerald-700">{peso(pay.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Summary */}
        <div className="flex justify-end">
          <div className="w-full sm:w-72 text-sm space-y-1.5">
            <div className="flex justify-between"><span className="text-gray-500">Total Amount Due</span><span className="font-semibold text-navy">{peso(total)}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Total Paid</span><span className="font-semibold text-emerald-700">− {peso(paid)}</span></div>
            <div className={`flex justify-between border-t-2 pt-2 text-base font-extrabold ${balance > 0 ? 'text-red-600 border-red-200' : 'text-emerald-700 border-emerald-200'}`}>
              <span>{balance > 0 ? 'Balance Due' : 'Fully Paid'}</span>
              <span>{peso(balance > 0 ? balance : 0)}</span>
            </div>
          </div>
        </div>

        <div className="mt-8 pt-4 border-t border-gray-100 text-xs text-gray-400 text-center">
          Thank you for your business. · This statement reflects records as of {fmtDate(new Date().toISOString())}.
        </div>
      </div>
    </div>
  );
}
