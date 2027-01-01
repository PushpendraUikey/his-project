import { useState, useEffect, useCallback } from 'react';
import { FlaskConical, CheckCircle, Clock, AlertTriangle, Beaker, Plus, Network, Cpu, Trash2 } from 'lucide-react';
import { api, formatDateTime, age } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { PageHeader, Spinner, ErrorBanner, Modal, EmptyState, PriorityBadge, StatCard } from '../components/ui';

const hasResult = (test) => ['resulted', 'verified'].includes(test.status);

const EMPTY_RESULT = { numeric_value:'', text_value:'', unit:'', reference_range_low:'', reference_range_high:'', abnormal_flag:'', is_critical:false };

export default function Lab() {
  const { user } = useAuth();
  const [orders, setOrders]         = useState([]);
  const [technicians, setTechs]     = useState([]);
  const [machines, setMachines]     = useState([]);
  const [stats, setStats]           = useState({ pending:0, collected:0, processing:0, urgent:0 });
  const [techId, setTechId]         = useState('');
  const [statusFilter, setFilter]   = useState('pending');
  const [loading, setLoading]       = useState(false);
  const [error, setError]           = useState('');
  const [selected, setSelected]     = useState(null);
  const [showCollect, setShowCollect] = useState(null);
  const [showResult, setShowResult] = useState(null);
  const [saving, setSaving]         = useState(false);
  const [fhirToast, setFhirToast]   = useState('');
  const [resultForm, setResultForm] = useState(EMPTY_RESULT);

  const showFhir = (msg) => { setFhirToast(msg); setTimeout(() => setFhirToast(''), 5000); };

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [ord, techs, macs, st] = await Promise.all([api.getLabOrders(statusFilter), api.getTechnicians(), api.getLabMachines(), api.getLabStats()]);
      setOrders(ord); setTechs(techs); setMachines(macs); setStats(st);
      if (!techId) {
        const myTech = user?.role === 'lab_technician'
          ? techs.find(t => t.provider_id === user.provider_id)
          : null;
        setTechId(myTech?.provider_id || techs[0]?.provider_id || '');
      }
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [statusFilter, techId]);

  useEffect(() => { load(); }, [load]);

  async function handleCollect(e) {
    e.preventDefault(); setSaving(true); setError('');
    const fd = new FormData(e.target);
    try {
      await api.collectSpecimen(showCollect.lab_order_id, {
        collected_by: technicians.find(t => t.provider_id === techId)?.full_name || 'Lab Tech',
        specimen_type: fd.get('specimen_type'),
      });
      setShowCollect(null); load();
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  // Starts empty, so a cancelled result never appears under another test or patient
  function openResult(test) {
    setError(''); setResultForm(EMPTY_RESULT);
    setShowResult({ order: selected, test });
  }

  async function handleResult(e) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      await api.enterResult({
        order_test_id: showResult.test.order_test_id,
        lab_order_id: showResult.order.lab_order_id,
        validated_by: techId,
        ...resultForm,
        numeric_value: resultForm.numeric_value ? parseFloat(resultForm.numeric_value) : null,
        is_critical: resultForm.is_critical,
      });
      setShowResult(null);

      // Refresh orders then check if all tests resulted
      await load();
      const refreshed = orders.find(o => o.lab_order_id === showResult.order.lab_order_id);
      const allDone = refreshed?.tests?.every(t => t.status === 'resulted');

      if (allDone) {
        // Send FHIR ORU R01 to HIE
        try {
          await api.sendLabResultMessage({
            lab_order_id: showResult.order.lab_order_id,
            triggered_by: user?.provider_id || techId,
          });
          showFhir(`✅ FHIR ORU R01 (Lab Results) sent to HIE — ${showResult.order.order_number}`);
        } catch { showFhir('⚠️ FHIR ORU R01 failed to send'); }
      } else {
        showFhir(`🧪 Result saved — ${refreshed?.tests?.filter(t => t.status === 'resulted').length || '?'} / ${refreshed?.tests?.length || '?'} tests done`);
      }

    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  const [showProcess, setShowProcess] = useState(null);
  const [procMachine, setProcMachine] = useState('');
  // Machine management
  const [showAddMachine, setShowAddMachine] = useState(false);
  const [newMachineName, setNewMachineName] = useState('');
  const [newMachineType, setNewMachineType] = useState('');
  const [machineTypes] = useState([
    'Autoanalyzer', 'Hematology Analyzer', 'Immunoassay Analyzer',
    'Chemistry Analyzer', 'Automated Analyzer', 'Blood Culture System',
    'Coagulation Analyzer', 'Blood Gas Analyzer', 'Urinalysis Analyzer', 'Other',
  ]);

  async function handleProcess(e) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      await api.processOnMachine(showProcess.lab_order_id, { machine_id: procMachine });
      const machineName = machines.find(m => String(m.id) === String(procMachine))?.name || 'machine';
      setShowProcess(null); setSelected(null); load();
      showFhir(`⚙️ Processing on ${machineName} — results go to the verifier in 3s...`);
      setTimeout(load, 3600); // refresh after simulation completes
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  async function handleAddMachine(e) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      await api.addLabMachine({ name: newMachineName, type: newMachineType });
      setNewMachineName(''); setNewMachineType('');
      setShowAddMachine(false);
      load();
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  async function handleDeleteMachine(machineId) {
    try {
      await api.deleteLabMachine(machineId);
      load();
    } catch (e) { setError(e.message); }
  }

  function setRF(k, v) { setResultForm(f => ({ ...f, [k]: v })); }

  const pendingCount    = parseInt(stats.pending    || 0);
  const collectCount    = parseInt(stats.collected  || 0);
  const processingCount = parseInt(stats.processing || 0);
  const criticalCount   = parseInt(stats.urgent     || 0);

  const statusTabs = [
    { key: 'pending',    label: 'Pending' },
    { key: 'collected',  label: 'Collected' },
    { key: 'processing', label: 'Processing' },
    { key: 'resulted',   label: 'Resulted' },
    { key: 'verified',   label: 'Verified' },
  ];

  return (
    <div className="flex h-screen overflow-hidden relative">
      {/* FHIR Toast */}
      {fhirToast && (
        <div className="fixed top-4 right-4 z-50 flex items-center gap-2 bg-slate-800 border border-violet-500/40 text-violet-400 text-sm rounded-xl px-5 py-3 shadow-xl">
          <Network className="w-4 h-4 shrink-0" />
          {fhirToast}
        </div>
      )}
      {/* Left: Order list */}
      <div className="w-96 border-r border-slate-800 flex flex-col bg-slate-950 overflow-hidden">
        <div className="px-4 py-4 border-b border-slate-800">
          <h2 className="font-semibold text-slate-200 mb-1">Laboratory</h2>
          <div className="mt-3">
            {user?.role === 'lab_technician' ? (
              <div className="text-xs text-slate-600">
                Technician: <span className="text-slate-300 font-medium">{user.full_name || 'You'}</span>
              </div>
            ) : (
              <>
                <label className="label">Technician</label>
                <select className="select text-xs" value={techId} onChange={e => setTechId(e.target.value)}>
                  {technicians.map(t => <option key={t.provider_id} value={t.provider_id}>{t.full_name}</option>)}
                </select>
              </>
            )}
          </div>
        </div>

        {/* Status filter tabs */}
        <div className="grid grid-cols-5 gap-px bg-slate-800 border-b border-slate-800">
          {statusTabs.map(({ key, label }) => (
            <button key={key} onClick={() => { setFilter(key); setSelected(null); }}
              className={`py-2 text-xs font-medium transition-colors ${
                statusFilter === key
                  ? 'bg-slate-900 text-cyan-400'
                  : 'bg-slate-950 text-slate-600 hover:text-slate-400'
              }`}>{label}</button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center py-8"><Spinner /></div>
          ) : orders.length === 0 ? (
            <EmptyState icon={FlaskConical} message={`No ${statusFilter} orders`} />
          ) : (
            orders.map(o => (
              <button key={o.lab_order_id} onClick={() => setSelected(o)}
                className={`w-full text-left px-4 py-3.5 border-b border-slate-800 hover:bg-slate-900 transition-colors ${selected?.lab_order_id === o.lab_order_id ? 'bg-slate-900 border-l-2 border-l-amber-500' : ''}`}>
                <div className="flex items-start justify-between mb-1">
                  <p className="text-sm font-medium text-slate-200 truncate">{o.patient_name}</p>
                  <PriorityBadge priority={o.priority} />
                </div>
                <p className="font-mono text-xs text-amber-400">{o.order_number}</p>
                <p className="text-xs text-slate-500 mt-0.5">{o.ward_name} · Bed {o.bed_number}</p>
                <p className="text-xs text-slate-600">
                  {o.tests?.length} test{o.tests?.length !== 1 ? 's' : ''} · Ordered {formatDateTime(o.ordered_at)}
                </p>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right: Detail */}
      <div className="flex-1 overflow-y-auto p-6">
        {!selected ? (
          <>
            <PageHeader title="Laboratory Module" subtitle="Manage specimen collection and result entry" />
            <ErrorBanner message={error} />
            <div className="grid grid-cols-4 gap-4 mb-6">
              <StatCard label="Pending Orders" value={pendingCount} color="text-amber-400" />
              <StatCard label="Collected" value={collectCount} color="text-blue-400" />
              <StatCard label="Processing" value={processingCount} color="text-cyan-400" />
              <StatCard label="Urgent / STAT" value={criticalCount} color="text-red-400" />
            </div>

            {/* Lab Machines Panel */}
            <div className="card mb-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-cyan-400" />
                  <p className="section-title mb-0">Lab Equipment</p>
                </div>
                <button className="btn-primary text-xs flex items-center gap-1 px-3 py-1.5"
                  onClick={() => setShowAddMachine(true)}>
                  <Plus className="w-3 h-3" /> Add Machine
                </button>
              </div>
              {machines.length === 0 ? (
                <p className="text-xs text-slate-500">No machines configured. Click "Add Machine" to register equipment.</p>
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {machines.map(m => (
                    <div key={m.id} className="bg-slate-800 border border-slate-700 rounded-lg px-4 py-3 flex items-start justify-between group">
                      <div>
                        <p className="text-sm font-medium text-slate-200 leading-tight">{m.name}</p>
                        <span className="inline-block mt-1 text-xs font-medium px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-400">{m.type}</span>
                      </div>
                      <button
                        onClick={() => handleDeleteMachine(m.id)}
                        className="opacity-0 group-hover:opacity-100 transition-opacity text-slate-600 hover:text-red-400 ml-2 mt-0.5"
                        title="Remove machine">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col items-center justify-center py-8 text-slate-600">
              <Beaker className="w-12 h-12 mb-4 opacity-30" />
              <p className="text-sm">Select an order from the list to begin processing</p>
            </div>
          </>
        ) : (
          <>
            <ErrorBanner message={error} />
            {/* Order header */}
            <div className="card mb-5">
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="font-mono text-sm text-amber-400">{selected.order_number}</span>
                    <PriorityBadge priority={selected.priority} />
                    <span className={`badge capitalize ${
                      ['resulted', 'verified'].includes(selected.order_status) ? 'badge-green' :
                      selected.order_status === 'processing' ? 'badge-cyan'  :
                      selected.order_status === 'collected'  ? 'badge-blue'  : 'badge-yellow'
                    }`}>{selected.order_status}</span>
                  </div>

                  {/* Patient info */}
                  <h2 className="text-lg font-semibold text-slate-100">{selected.patient_name}</h2>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1 text-xs text-slate-500">
                    <span>MRN: <span className="text-slate-300">{selected.mrn}</span></span>
                    <span>Age: <span className="text-slate-300">{age(selected.dob)}</span></span>
                    {selected.gender && <span>Sex: <span className="text-slate-300 capitalize">{selected.gender}</span></span>}
                    {selected.blood_group && <span>BG: <span className="text-slate-300">{selected.blood_group}</span></span>}
                    <span>Ward: <span className="text-slate-300">{selected.ward_name} · Bed {selected.bed_number}</span></span>
                  </div>
                  {selected.chief_complaint && (
                    <p className="text-xs text-slate-600 mt-1 italic">"{selected.chief_complaint}"</p>
                  )}
                  <p className="text-xs text-slate-600 mt-1">
                    Ordered by Dr. {selected.ordering_doctor} · {formatDateTime(selected.ordered_at)}
                  </p>

                  {/* Machine badge — shown once assigned */}
                  {selected.machine_name && (
                    <div className="inline-flex items-center gap-1.5 mt-2 bg-cyan-500/10 border border-cyan-500/30 rounded px-2 py-1">
                      <Cpu className="w-3 h-3 text-cyan-400" />
                      <span className="text-xs text-cyan-300 font-medium">{selected.machine_name}</span>
                      <span className="text-xs text-cyan-600">{selected.machine_type}</span>
                    </div>
                  )}
                </div>
                <div className="flex gap-2 shrink-0 ml-4">
                  {selected.order_status === 'pending' && (
                    <button className="btn-secondary flex items-center gap-1.5 text-sm"
                      onClick={() => setShowCollect(selected)}>
                      <CheckCircle className="w-4 h-4 text-emerald-400" /> Mark Collected
                    </button>
                  )}
                  {selected.order_status === 'collected' && (
                    <button className="btn-primary flex items-center gap-1.5 text-sm"
                      onClick={() => setShowProcess(selected)}>
                      <Beaker className="w-4 h-4" /> Process on Machine
                    </button>
                  )}
                </div>
              </div>
              {selected.collected_at && (
                <div className="mt-3 pt-3 border-t border-slate-800 text-xs text-slate-500">
                  Collected: {formatDateTime(selected.collected_at)} by {selected.collected_by || '—'} · Specimen: <span className="text-slate-300">{selected.specimen_type || '—'}</span>
                </div>
              )}
            </div>

            {/* Tests */}
            <p className="section-title">Tests ({selected.tests?.length})</p>
            <div className="space-y-3">
              {selected.tests?.map((t, i) => (
                <div key={t.order_test_id || i}
                  className={`card-sm flex items-center justify-between ${
                    hasResult(t) ? 'border-emerald-500/20' : ''
                  }`}>
                  <div className="flex items-center gap-3">
                    <div className={`w-2 h-2 rounded-full shrink-0 ${
                      hasResult(t) ? 'bg-emerald-400' : 'bg-slate-600'
                    }`} />
                    <div>
                      <p className="text-sm font-medium text-slate-200">{t.test_name}</p>
                      <p className="text-xs text-slate-500">{t.test_code}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`badge text-xs capitalize ${hasResult(t) ? 'badge-green' : 'badge-gray'}`}>
                      {t.status}
                    </span>
                    {!hasResult(t) && selected.order_status !== 'pending' && (
                      <button className="btn-primary text-xs px-3 py-1.5 flex items-center gap-1"
                        onClick={() => openResult(t)}>
                        <Plus className="w-3 h-3" /> Enter Result
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Collect specimen modal */}
      <Modal open={!!showCollect} onClose={() => setShowCollect(null)} title="Mark Specimen Collected">
        {showCollect && (
          <form onSubmit={handleCollect} className="space-y-4">
            <div className="bg-slate-800 rounded-lg px-4 py-3 text-sm">
              <p className="font-medium text-slate-200">{showCollect.patient_name}</p>
              <p className="text-slate-500 text-xs">{showCollect.order_number}</p>
            </div>
            <div>
              <label className="label">Specimen Type *</label>
              <select name="specimen_type" className="select" required>
                {['Whole Blood (EDTA)','Serum','Whole Blood','Citrated Plasma','Mid-stream Urine','Nasopharyngeal Swab'].map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div className="flex gap-3">
              <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>
                {saving ? <Spinner className="w-4 h-4" /> : <CheckCircle className="w-4 h-4" />}
                Confirm Collection
              </button>
              <button type="button" className="btn-secondary" onClick={() => setShowCollect(null)}>Cancel</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Process on Machine Modal */}
      <Modal open={!!showProcess} onClose={() => setShowProcess(null)} title="Process on Lab Machine">
        {showProcess && (
          <form onSubmit={handleProcess} className="space-y-4">
            <div className="bg-slate-800 rounded-lg px-4 py-3 text-sm">
              <p className="font-medium text-slate-200">Order {showProcess.order_number}</p>
              <p className="text-slate-500 text-xs">For {showProcess.patient_name}</p>
            </div>
            <div>
              <label className="label">Select Machine</label>
              <select className="select" value={procMachine} onChange={e => setProcMachine(e.target.value)} required>
                <option value="">-- Choose Machine --</option>
                {machines.map(m => (
                  <option key={m.id} value={m.id}>{m.name} ({m.type})</option>
                ))}
                {machines.length === 0 && <option value="1">Simulated Machine 1</option>}
              </select>
            </div>
            <div className="flex gap-3 mt-4">
              <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>
                {saving ? <Spinner className="w-4 h-4" /> : <Clock className="w-4 h-4" />}
                Start Processing (3s delay)
              </button>
              <button type="button" className="btn-secondary" onClick={() => setShowProcess(null)}>Cancel</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Add Machine modal */}
      <Modal open={showAddMachine} onClose={() => setShowAddMachine(false)} title="Add Lab Machine">
        <form onSubmit={handleAddMachine} className="space-y-4">
          <ErrorBanner message={error} />
          <div>
            <label className="label">Machine Name *</label>
            <input className="input" placeholder="e.g. Beckman Coulter AU5800"
              value={newMachineName} onChange={e => setNewMachineName(e.target.value)} required />
          </div>
          <div>
            <label className="label">Machine Type *</label>
            <select className="select" value={newMachineType} onChange={e => setNewMachineType(e.target.value)} required>
              <option value="">-- Select Type --</option>
              {machineTypes.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="flex gap-3">
            <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>
              {saving ? <Spinner className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              Add Machine
            </button>
            <button type="button" className="btn-secondary" onClick={() => setShowAddMachine(false)}>Cancel</button>
          </div>
        </form>
      </Modal>

      {/* Enter result modal */}
      <Modal open={!!showResult} onClose={() => setShowResult(null)} title="Enter Test Result">
        {showResult && (
          <form onSubmit={handleResult} className="space-y-4">
            <ErrorBanner message={error} />
            <div className="bg-slate-800 rounded-lg px-4 py-3">
              <p className="text-sm font-medium text-slate-200">{showResult.test.test_name}</p>
              <div className="flex items-center gap-3 mt-1">
                {showResult.test.test_code && (
                  <span className="font-mono text-xs text-cyan-400">LOINC: {showResult.test.test_code}</span>
                )}
                {showResult.test.category && (
                  <span className="text-xs text-slate-500 capitalize">{showResult.test.category}</span>
                )}
                {showResult.test.specimen_required && (
                  <span className="text-xs text-slate-600">{showResult.test.specimen_required}</span>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Numeric Value</label>
                <input className="input" type="number" step="any" placeholder="e.g. 12.5"
                  value={resultForm.numeric_value} onChange={e => setRF('numeric_value', e.target.value)} />
              </div>
              <div>
                <label className="label">Unit</label>
                <input className="input" placeholder="e.g. g/dL, mmol/L"
                  value={resultForm.unit} onChange={e => setRF('unit', e.target.value)} />
              </div>
              <div>
                <label className="label">Reference Low</label>
                <input className="input" placeholder="e.g. 11.5"
                  value={resultForm.reference_range_low} onChange={e => setRF('reference_range_low', e.target.value)} />
              </div>
              <div>
                <label className="label">Reference High</label>
                <input className="input" placeholder="e.g. 16.5"
                  value={resultForm.reference_range_high} onChange={e => setRF('reference_range_high', e.target.value)} />
              </div>
              <div>
                <label className="label">Abnormal Flag</label>
                <select className="select" value={resultForm.abnormal_flag} onChange={e => setRF('abnormal_flag', e.target.value)}>
                  <option value="">— Normal —</option>
                  {['N','L','H','LL','HH','A','POS','NEG'].map(f => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Text Result</label>
                <input className="input" placeholder="e.g. No growth, Positive"
                  value={resultForm.text_value} onChange={e => setRF('text_value', e.target.value)} />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm text-red-400 cursor-pointer">
              <input type="checkbox" checked={resultForm.is_critical}
                onChange={e => setRF('is_critical', e.target.checked)} className="accent-red-500" />
              <AlertTriangle className="w-3.5 h-3.5" /> Mark as Critical Value
            </label>
            <div className="flex gap-3">
              <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>
                {saving ? <Spinner className="w-4 h-4" /> : <FlaskConical className="w-4 h-4" />}
                Submit Result
              </button>
              <button type="button" className="btn-secondary" onClick={() => setShowResult(null)}>Cancel</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
