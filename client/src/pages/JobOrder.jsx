import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { fmtDate, CATEGORY_MAP } from '../constants';
import { Spinner, Button } from '../components';

// Mockup / sample photo block for the printable job order. Renders a
// placeholder note when there's no photo or the link isn't a direct image.
function JOPhoto({ url }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) {
    return (
      <div className="h-48 rounded-lg border border-dashed border-gray-300 bg-cloud/50 flex items-center justify-center text-sm text-gray-400">
        No sample / mockup photo
      </div>
    );
  }
  return (
    <img src={url} alt="Sample / mockup" onError={() => setBroken(true)}
         className="max-h-80 w-auto rounded-lg border border-gray-200 object-contain bg-cloud mx-auto" />
  );
}

// Printable Job Order sheet for the workshop — production details + photo,
// with NO prices or amounts.
export default function JobOrder() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [project, setProject] = useState(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    api.get(`/projects/${id}`).then(setProject).catch(() => setNotFound(true));
  }, [id]);

  if (notFound) return <div className="text-gray-400 py-12 text-center">Could not load this job order.</div>;
  if (!project) return <Spinner />;

  const customer = project.customer_company || project.customer_name || '—';
  const totalQty = (project.items || []).reduce((a, it) => a + Number(it.quantity || 0), 0);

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
            <div className="text-lg font-extrabold text-navy tracking-wide">JOB ORDER</div>
            <div className="text-base font-bold text-gray-700">{project.job_order_number}</div>
            <div className="text-xs text-gray-500 mt-1">Printed: {fmtDate(new Date().toISOString())}</div>
          </div>
        </div>

        {/* Customer + job order meta */}
        <div className="grid grid-cols-2 gap-6 mb-6 text-sm">
          <div>
            <div className="text-xs text-gray-400 uppercase tracking-wide mb-1">Customer</div>
            <div className="font-bold text-navy">{customer}</div>
            {project.customer_company && project.customer_name && (
              <div className="text-gray-600">{project.customer_name}</div>
            )}
            {project.customer_contact && <div className="text-gray-600">{project.customer_contact}</div>}
          </div>
          <div className="text-right space-y-0.5">
            {project.project_name && <div className="flex justify-between gap-4"><span className="text-gray-400">Project</span><span className="text-gray-700 text-right">{project.project_name}</span></div>}
            <div className="flex justify-between gap-4"><span className="text-gray-400">Category</span><span className="text-gray-700">{CATEGORY_MAP[project.category] || project.category}</span></div>
            <div className="flex justify-between gap-4"><span className="text-gray-400">Order Date</span><span className="text-gray-700">{fmtDate(project.created_at)}</span></div>
            <div className="flex justify-between gap-4"><span className="text-gray-400">Target Date</span><span className="font-semibold text-navy">{fmtDate(project.target_date)}</span></div>
            {project.priority && project.priority !== 'normal' && (
              <div className="flex justify-between gap-4"><span className="text-gray-400">Priority</span><span className="font-semibold text-red-600 uppercase">{project.priority}</span></div>
            )}
          </div>
        </div>

        {/* Items to produce — quantities only, no prices */}
        <table className="w-full text-sm mb-6">
          <thead>
            <tr className="bg-navy text-white text-left">
              <th className="px-3 py-2 font-semibold">Item / Description</th>
              <th className="px-3 py-2 font-semibold text-right w-24">Qty</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {project.items.map((it, i) => (
              <tr key={i}>
                <td className="px-3 py-2">{it.description || project.project_name || '—'}</td>
                <td className="px-3 py-2 text-right font-medium text-navy">{it.quantity}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-gray-300 font-bold text-navy">
              <td className="px-3 py-2 text-right">Total Quantity</td>
              <td className="px-3 py-2 text-right">{totalQty}</td>
            </tr>
          </tfoot>
        </table>

        {/* Sizes / design notes */}
        {project.design_notes && (
          <div className="mb-5">
            <div className="text-xs text-gray-400 uppercase tracking-wide mb-1">Sizes / Design Notes</div>
            <p className="text-sm text-gray-700 whitespace-pre-wrap bg-cloud rounded-lg p-3">{project.design_notes}</p>
          </div>
        )}

        {/* Remarks */}
        {project.remarks && (
          <div className="mb-5">
            <div className="text-xs text-gray-400 uppercase tracking-wide mb-1">Remarks / Instructions</div>
            <p className="text-sm text-gray-700 whitespace-pre-wrap bg-amber-50 border border-amber-100 rounded-lg p-3">{project.remarks}</p>
          </div>
        )}

        {/* Design file link */}
        {project.design_file_url && (
          <div className="mb-5 text-sm">
            <span className="text-xs text-gray-400 uppercase tracking-wide">Design File: </span>
            <a href={project.design_file_url} target="_blank" rel="noreferrer" className="text-navy font-medium underline break-all">{project.design_file_url}</a>
          </div>
        )}

        {/* Sample / mockup photo */}
        <div className="mb-6">
          <div className="text-xs text-gray-400 uppercase tracking-wide mb-2">Sample / Mockup Photo</div>
          <JOPhoto url={project.mockup_url} />
        </div>

        {/* Sign-off */}
        <div className="grid grid-cols-2 gap-8 mt-10 pt-2 text-sm">
          <div>
            <div className="border-t border-gray-400 pt-1 text-gray-500">Prepared by</div>
          </div>
          <div>
            <div className="border-t border-gray-400 pt-1 text-gray-500">Received / Approved by</div>
          </div>
        </div>

        <div className="mt-8 pt-4 border-t border-gray-100 text-xs text-gray-400 text-center">
          Job Order — production copy. · Printed {fmtDate(new Date().toISOString())}.
        </div>
      </div>
    </div>
  );
}
