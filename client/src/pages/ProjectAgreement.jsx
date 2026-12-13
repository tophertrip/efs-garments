import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { peso, fmtDate } from '../constants';
import { Spinner, Button } from '../components';

// Printable per-project Service / Production Agreement.
// Standard terms: 60% downpayment to begin production; the balance must be
// paid in full before the finished product is released / received.
export default function ProjectAgreement() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [project, setProject] = useState(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    api.get(`/projects/${id}`).then(setProject).catch(() => setNotFound(true));
  }, [id]);

  if (notFound) return <div className="text-gray-400 py-12 text-center">Could not load this agreement.</div>;
  if (!project) return <Spinner />;

  const total = Number(project.total_amount || 0);
  const downpayment = Math.round(total * 0.6 * 100) / 100;
  const balance = Math.round((total - downpayment) * 100) / 100;
  const customer = project.customer_company || project.customer_name || '____________________';
  // The contact person's name, shown alongside the company when both exist.
  const customerPerson = project.customer_company && project.customer_name ? project.customer_name : '';
  const clientPrintedName = project.customer_name || project.customer_company || '';
  const today = fmtDate(new Date().toISOString());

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
            <div className="text-lg font-extrabold text-navy tracking-wide">PROJECT AGREEMENT</div>
            <div className="text-xs text-gray-500 mt-1">Date: {today}</div>
          </div>
        </div>

        {/* Parties */}
        <p className="text-sm text-gray-700 leading-relaxed mb-5">
          This Agreement is entered into on <b>{today}</b> by and between
          <b> EFS Garments Manufacturing</b> (the &ldquo;Company&rdquo;) and
          <b> {customer}</b>{customerPerson && <>, represented by <b>{customerPerson}</b>,</>} (the
          &ldquo;Client&rdquo;) for the production of the items described below.
        </p>

        {/* Project / job order meta */}
        <div className="grid grid-cols-2 gap-6 mb-6 text-sm">
          <div>
            <div className="text-xs text-gray-400 uppercase tracking-wide mb-1">Client</div>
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

        {/* Scope / line items */}
        <div className="text-xs text-gray-400 uppercase tracking-wide mb-2">Scope of Work</div>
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
            {(project.items || []).map((it, i) => (
              <tr key={i}>
                <td className="px-3 py-2">{it.description || project.project_name || '—'}</td>
                <td className="px-3 py-2 text-right">{it.quantity}</td>
                <td className="px-3 py-2 text-right">{peso(it.unit_price)}</td>
                <td className="px-3 py-2 text-right font-medium text-navy">{peso(it.line_total)}</td>
              </tr>
            ))}
            {(project.items || []).length === 0 && (
              <tr><td className="px-3 py-3 text-gray-400" colSpan={4}>No items listed yet.</td></tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-gray-300 font-bold text-navy">
              <td className="px-3 py-2" colSpan={3}>Total Contract Amount</td>
              <td className="px-3 py-2 text-right">{peso(total)}</td>
            </tr>
          </tfoot>
        </table>

        {/* Payment terms — the core of this agreement */}
        <div className="rounded-lg border-2 border-navy/15 bg-cloud/40 p-4 mb-6">
          <div className="text-sm font-extrabold text-navy mb-3">Payment Terms</div>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-700"><b>60% Downpayment</b> — required before production begins</span>
              <span className="font-bold text-navy">{peso(downpayment)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-700"><b>40% Balance</b> — payable in full before release of the product</span>
              <span className="font-bold text-navy">{peso(balance)}</span>
            </div>
            <div className="flex justify-between border-t border-navy/15 pt-2 font-extrabold text-navy">
              <span>Total Contract Amount</span>
              <span>{peso(total)}</span>
            </div>
          </div>
        </div>

        {/* Terms & conditions */}
        <div className="text-sm text-gray-700 leading-relaxed mb-8">
          <div className="text-xs text-gray-400 uppercase tracking-wide mb-2">Terms &amp; Conditions</div>
          <ol className="list-decimal pl-5 space-y-1.5">
            <li>A <b>60% downpayment</b> of the Total Contract Amount is required before the Company begins production.</li>
            <li>The <b>remaining balance must be paid in full before the finished product is released or received</b> by the Client. No items will be released until payment is complete.</li>
            <li>The downpayment is <b>non-refundable</b> once production has started.</li>
            <li>Production timelines are estimated from the date the downpayment is received and the final design/mockup is approved.</li>
            <li>Any changes requested after design approval may result in additional charges and an extended timeline.</li>
            <li>The Client is responsible for reviewing and approving the final design, sizing, and quantities prior to production.</li>
          </ol>
        </div>

        {/* Signatures */}
        <div className="grid grid-cols-2 gap-10 mt-12 text-sm">
          <div className="text-center">
            <div className="font-bold text-navy pb-1 min-h-[1.25rem]">{clientPrintedName}</div>
            <div className="border-t border-gray-400 pt-2">Client Signature over Printed Name</div>
            <div className="text-gray-400 text-xs mt-1">Date: ____________________</div>
          </div>
          <div className="text-center">
            <div className="border-t border-gray-400 pt-2">EFS Garments Manufacturing — Authorized Representative</div>
            <div className="text-gray-400 text-xs mt-1">Date: ____________________</div>
          </div>
        </div>

        <div className="mt-8 pt-4 border-t border-gray-100 text-xs text-gray-400 text-center">
          EFS Garments Manufacturing · Job Order {project.job_order_number} · Prepared {today}
        </div>
      </div>
    </div>
  );
}
