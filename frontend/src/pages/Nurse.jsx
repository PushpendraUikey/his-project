import { useState, useEffect, useCallback, useRef } from 'react';
import { HeartPulse, Thermometer, Wind, Activity, Plus, FileText, ChevronDown, ChevronUp, AlertCircle } from 'lucide-react';
import { api, formatDateTime, formatTime, age, getVitalStatus, getBpStatus, criticalVitals, VITAL_STATUS_COLORS } from '../lib/api';
import { PageHeader, Spinner, ErrorBanner, Modal, EmptyState, StatCard } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const EMPTY_VITALS = { systolic_bp:'', diastolic_bp:'', heart_rate:'', temperature:'', spo2:'', respiratory_rate:'', weight_kg:'', height_cm:'' };
const NO_DETAILS = { vitals: [], notes: [] };
const EMPTY_NOTE = { note_type: 'nursing', note_content: '' };
const REFRESH_MS = 30 * 1000;

async function fetchDetails(admissionId) {
  const [vitals, notes] = await Promise.all([api.getVitals(admissionId), api.getNotes(admissionId)]);
  return { vitals, notes };
}

export default function Nurse() {
  const { user } = useAuth();
  // nurseId is always the logged-in user — never changeable
  const nurseId = user?.provider_id || '';
  const nurseName = user?.full_name || 'Unknown';

  const [admissions, setAdmissions] = useState([]);
  const [loading, setLoading]       = useState(false);
  const [error, setError]           = useState('');
  const [selected, setSelected]     = useState(null);
  const [details, setDetails]       = useState(null); // { vitals, notes } of the open patient, null until loaded
  const { vitals, notes }           = details || NO_DETAILS;
  const openId                      = useRef(null);   // admission on screen, to ignore late replies for others
  const [detailTab, setDetailTab]   = useState('vitals');
  const [showVitals, setShowVitals] = useState(false);
  const [showNote, setShowNote]     = useState(false);
  const [saving, setSaving]         = useState(false);
  const [vitalsForm, setVitalsForm] = useState(EMPTY_VITALS);
  const [noteForm, setNoteForm] = useState(EMPTY_NOTE);

  const [updatedAt, setUpdatedAt]   = useState(null);
  const [outdated, setOutdated]     = useState(false); // the last update failed or has not answered
  const updates                     = useRef({ started: 0, shown: 0 });

  // Loads the list and the open patient, so that what other nurses record appears here too
  const refresh = useCallback(async () => {
    const update = ++updates.current.started;
    const id = openId.current;
    try {
      const [adm, latest] = await Promise.all([
        api.getNurseAdmissions(),
        id && fetchDetails(id).catch(() => null), // must not hold back the list
      ]);
      if (update < updates.current.shown) return; // a later update is already on screen
      updates.current.shown = update;
      setAdmissions(adm);
      setSelected(open => adm.find(a => a.admission_id === open?.admission_id) || open);
      if (latest && openId.current === id) setDetails(latest);
      const complete = !id || !!latest;
      if (complete) setUpdatedAt(new Date());
      setOutdated(!complete);
    } catch {
      if (update > updates.current.shown) setOutdated(true);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    refresh().finally(() => setLoading(false));
    const timer = setInterval(() => {
      if (updates.current.shown < updates.current.started) setOutdated(true);
      refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  async function openPatient(adm) {
    openId.current = adm.admission_id;
    setSelected(adm); setDetails(null); setDetailTab('vitals'); setError('');
    // Unsaved entries belong to the patient they were typed for
    if (adm.admission_id !== selected?.admission_id) { setVitalsForm(EMPTY_VITALS); setNoteForm(EMPTY_NOTE); }
    // The reply may arrive after the nurse has opened another patient
    try {
      const latest = await fetchDetails(adm.admission_id);
      if (openId.current === adm.admission_id) setDetails(latest);
    } catch (e) { if (openId.current === adm.admission_id) setError(e.message); }
  }

  async function submitVitals(e) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      const payload = { admission_id: selected.admission_id, recorded_by: nurseId };
      Object.entries(vitalsForm).forEach(([k, v]) => { if (v !== '') payload[k] = parseFloat(v); });
      await api.recordVitals(payload);
      setShowVitals(false); setVitalsForm(EMPTY_VITALS);
      await refresh(); // the list too, as the patient may now be critical or no longer be
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  async function submitNote(e) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      await api.addNote({ admission_id: selected.admission_id, author_id: nurseId, ...noteForm });
      setShowNote(false); setNoteForm(EMPTY_NOTE);
      await refresh();
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  function setVF(k, v) { setVitalsForm(f => ({ ...f, [k]: v })); }

  const isPatientCritical = (adm) => criticalVitals(adm.latest_vitals).length > 0;

  // Get critical patients count
  const criticalCount = admissions.filter(isPatientCritical).length;

  // Sort admissions with critical patients first
  const sortedAdmissions = [...admissions].sort((a, b) => {
    const aCritical = isPatientCritical(a);
    const bCritical = isPatientCritical(b);
    if (aCritical && !bCritical) return -1;
    if (!aCritical && bCritical) return 1;
    return 0;
  });

  const vitalIcon = (label, value, unit, status) => {
    const statusColor = value ? VITAL_STATUS_COLORS[status] : 'bg-slate-800';
    const textColor = status === 'critical' ? 'text-red-400' : status === 'warning' ? 'text-orange-400' : 'text-slate-100';

    return (
      <div className={`rounded-lg p-3 ${statusColor}`}>
        <p className="text-xs text-slate-500 mb-1">{label}</p>
        <p className={`text-lg font-semibold ${textColor}`}>
          {value ?? '—'} <span className="text-xs font-normal text-slate-500">{unit}</span>
        </p>
      </div>
    );
  };

  return (
    <div className="flex h-screen overflow-hidden">
      {/* Patient list panel */}
      <div className="w-80 border-r border-slate-800 flex flex-col bg-slate-950 overflow-hidden">
        <div className="px-4 py-4 border-b border-slate-800">
          <h2 className="font-semibold text-slate-200 mb-1">Nurse's Station</h2>
          <div className="flex items-center gap-2 mb-3">
            <p className="text-xs text-slate-500">{updatedAt ? `${admissions.length} active patients` : 'Patients'}</p>
            {criticalCount > 0 && (
              <span className="badge badge-red text-xs flex items-center gap-1">
                <AlertCircle className="w-3 h-3" />
                {criticalCount} critical
              </span>
            )}
          </div>
          {outdated ? (
            <p className="text-xs text-orange-400">
              {updatedAt ? `Not updated since ${formatTime(updatedAt)}` : 'The list could not be loaded'}. Trying again.
            </p>
          ) : updatedAt && <p className="text-xs text-slate-600">Updated {formatTime(updatedAt)}</p>}
          <div className="mt-3">
            <label className="label">Logged in as</label>
            <p className="text-xs text-slate-300 bg-slate-800 rounded px-3 py-2">{nurseName}</p>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center py-8"><Spinner /></div>
          ) : admissions.length === 0 ? (
            updatedAt && <EmptyState icon={HeartPulse} message="No active patients" />
          ) : (
            sortedAdmissions.map(a => {
              const isCritical = isPatientCritical(a);
              return (
                <button key={a.admission_id} onClick={() => openPatient(a)}
                  className={`w-full text-left px-4 py-3.5 border-b border-slate-800 hover:bg-slate-900 transition-colors ${selected?.admission_id === a.admission_id ? 'bg-slate-900 border-l-2 border-l-cyan-500' : ''}`}>
                  <div className="flex items-start justify-between mb-1">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      {isCritical && (
                        <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse flex-shrink-0"></div>
                      )}
                      <p className="text-sm font-medium text-slate-200 truncate">{a.patient_name}</p>
                    </div>
                    <div className="flex items-center gap-1 ml-1 shrink-0">
                      {isCritical && (
                        <span className="badge badge-red text-xs">CRITICAL</span>
                      )}
                      <span className={`badge text-xs ${a.ward_type === 'icu' ? 'badge-red' : 'badge-gray'}`}>
                        {a.ward_type?.toUpperCase() || 'GEN'}
                      </span>
                    </div>
                  </div>
                  {isCritical && (
                    <p className="text-xs text-red-400 mb-1">{criticalVitals(a.latest_vitals).join(' · ')}</p>
                  )}
                  <p className="text-xs text-slate-500">Bed {a.bed_number} · {a.ward_name}</p>
                  <p className="text-xs text-slate-600 mt-0.5">{age(a.dob)} · {a.gender}</p>
                  {a.last_vitals_at && (
                    <p className="text-xs text-emerald-600 mt-1">Vitals: {formatDateTime(a.last_vitals_at)}</p>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Detail panel */}
      <div className="flex-1 overflow-y-auto p-6">
        {!selected ? (
          <div className="flex flex-col items-center justify-center h-full text-slate-600">
            <HeartPulse className="w-12 h-12 mb-4 opacity-30" />
            <p className="text-sm">Select a patient to view details</p>
          </div>
        ) : (
          <>
            <ErrorBanner message={error} />
            {/* Patient header */}
            <div className="card mb-5">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-full bg-pink-500/20 flex items-center justify-center text-pink-300 font-semibold">
                    {selected.patient_name.split(' ').map(n=>n[0]).join('').slice(0,2)}
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-slate-100">{selected.patient_name}</h2>
                    <p className="text-sm text-slate-500">{selected.mrn} · {age(selected.dob)} · {selected.gender} · {selected.blood_group || 'Unknown blood group'}</p>
                    <p className="text-xs text-slate-600 mt-0.5">Bed {selected.bed_number} · {selected.ward_name} · Dr. {selected.attending_doctor}</p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button className="btn-secondary flex items-center gap-1 text-xs" onClick={() => setShowNote(true)}>
                    <FileText className="w-3.5 h-3.5" /> Add Note
                  </button>
                  <button className="btn-primary flex items-center gap-1 text-xs" onClick={() => setShowVitals(true)}>
                    <Plus className="w-3.5 h-3.5" /> Record Vitals
                  </button>
                </div>
              </div>
              {selected.chief_complaint && (
                <div className="mt-3 pt-3 border-t border-slate-800">
                  <p className="text-xs text-slate-500">Chief complaint: <span className="text-slate-300">{selected.chief_complaint}</span></p>
                </div>
              )}
            </div>

            {/* Vitals Legend */}
            <div className="mb-4 p-3 bg-slate-900/50 rounded-lg border border-slate-800">
              <p className="text-xs font-medium text-slate-400 mb-2">Vital Status Legend</p>
              <div className="flex gap-4 flex-wrap text-xs">
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded bg-green-500/20 border border-green-500/50"></div>
                  <span className="text-slate-400">Normal</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded bg-orange-500/20 border border-orange-500/50"></div>
                  <span className="text-slate-400">Warning</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded bg-red-500/20 border border-red-500/50"></div>
                  <span className="text-slate-400">Critical</span>
                </div>
              </div>
            </div>

            {/* Latest vitals summary */}
            {vitals.length > 0 && (() => {
              const lv = vitals[0];
              return (
                <div className="mb-5">
                  <p className="section-title">Latest Vitals · {formatDateTime(lv.recorded_at)}</p>
                  <div className="grid grid-cols-4 gap-3">
                    {vitalIcon('Blood Pressure', lv.systolic_bp && lv.diastolic_bp ? `${lv.systolic_bp}/${lv.diastolic_bp}` : null, 'mmHg', getBpStatus(lv))}
                    {vitalIcon('Heart Rate', lv.heart_rate, 'bpm', getVitalStatus('heart_rate', lv.heart_rate))}
                    {vitalIcon('SpO₂', lv.spo2, '%', getVitalStatus('spo2', lv.spo2))}
                    {vitalIcon('Temperature', lv.temperature, '°C', getVitalStatus('temperature', lv.temperature))}
                  </div>
                </div>
              );
            })()}

            {/* Tabs */}
            <div className="flex gap-1 mb-4 bg-slate-900 border border-slate-800 rounded-lg p-1 w-fit">
              {['vitals','notes'].map(t => (
                <button key={t} onClick={() => setDetailTab(t)}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-all capitalize ${
                    detailTab === t ? 'bg-slate-700 text-slate-100' : 'text-slate-500 hover:text-slate-300'
                  }`}>{t}</button>
              ))}
            </div>

            {!details ? (
              !error && <div className="flex justify-center py-16"><Spinner /></div>
            ) : detailTab === 'vitals' ? (
              <div className="space-y-3">
                {vitals.length === 0 ? <EmptyState icon={Activity} message="No vitals recorded yet" /> :
                  vitals.map((v, i) => (
                    <div key={v.vital_id || i} className="card-sm">
                      <div className="flex items-center justify-between mb-3">
                        <p className="text-xs text-slate-500">{formatDateTime(v.recorded_at)}</p>
                        <p className="text-xs text-slate-600">By {v.recorded_by_name || '—'}</p>
                      </div>
                      <div className="grid grid-cols-4 gap-3 text-sm">
                        {[
                          { key: 'systolic_bp', label: 'BP', value: v.systolic_bp && v.diastolic_bp ? `${v.systolic_bp}/${v.diastolic_bp} mmHg` : null },
                          { key: 'heart_rate', label: 'HR', value: v.heart_rate ? `${v.heart_rate} bpm` : null },
                          { key: 'spo2', label: 'SpO₂', value: v.spo2 ? `${v.spo2}%` : null },
                          { key: 'temperature', label: 'Temp', value: v.temperature ? `${v.temperature}°C` : null },
                          { key: 'respiratory_rate', label: 'RR', value: v.respiratory_rate ? `${v.respiratory_rate}/min` : null },
                          { key: null, label: 'Weight', value: v.weight_kg ? `${v.weight_kg} kg` : null },
                        ].map(({ key, label, value }) => {
                          if (!value) return null;

                          let statusColor = 'text-slate-300';
                          if (key) {
                            const status = key === 'systolic_bp' ? getBpStatus(v) : getVitalStatus(key, v[key]);
                            statusColor = status === 'critical' ? 'text-red-400' : status === 'warning' ? 'text-orange-400' : 'text-green-400';
                          }

                          return (
                            <div key={label}>
                              <p className="text-xs text-slate-600">{label}</p>
                              <p className={statusColor}>{value}</p>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                }
              </div>
            ) : (
              <div className="space-y-3">
                {notes.length === 0 ? <EmptyState icon={FileText} message="No notes recorded yet" /> :
                  notes.map((n, i) => (
                    <div key={n.note_id || i} className="card-sm">
                      <div className="flex items-center justify-between mb-2">
                        <span className="badge badge-cyan capitalize">{n.note_type}</span>
                        <div className="text-right">
                          <p className="text-xs text-slate-500">{formatDateTime(n.noted_at)}</p>
                          <p className="text-xs text-slate-600">{n.author_name}</p>
                        </div>
                      </div>
                      <p className="text-sm text-slate-300 leading-relaxed">{n.note_content}</p>
                    </div>
                  ))
                }
              </div>
            )}
          </>
        )}
      </div>

      {/* Vitals modal */}
      <Modal open={showVitals} onClose={() => setShowVitals(false)} title="Record Vitals">
        <form onSubmit={submitVitals} className="space-y-4">
          <ErrorBanner message={error} />
          <div className="grid grid-cols-2 gap-4">
            {[
              ['systolic_bp','Systolic BP','mmHg'], ['diastolic_bp','Diastolic BP','mmHg'],
              ['heart_rate','Heart Rate','bpm'], ['temperature','Temperature','°C'],
              ['spo2','SpO₂','%'], ['respiratory_rate','Respiratory Rate','/min'],
              ['weight_kg','Weight','kg','0.01'], ['height_cm','Height','cm'],
            ].map(([k, label, unit, step = '0.1']) => (
              <div key={k}>
                <label className="label">{label} <span className="text-slate-600 normal-case">({unit})</span></label>
                {/* Without min, browsers check the step only on Enter, not when Save is clicked */}
                <input className="input" type="number" min="0" step={step} placeholder="—"
                  value={vitalsForm[k]} onChange={e => setVF(k, e.target.value)} />
              </div>
            ))}
          </div>
          <div className="flex gap-3 pt-1">
            <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>
              {saving ? <Spinner className="w-4 h-4" /> : <Activity className="w-4 h-4" />}
              Save Vitals
            </button>
            <button type="button" className="btn-secondary" onClick={() => setShowVitals(false)}>Cancel</button>
          </div>
        </form>
      </Modal>

      {/* Note modal */}
      <Modal open={showNote} onClose={() => setShowNote(false)} title="Add Nursing Note">
        <form onSubmit={submitNote} className="space-y-4">
          <div>
            <label className="label">Note Type</label>
            <select className="select" value={noteForm.note_type} onChange={e => setNoteForm(f => ({ ...f, note_type: e.target.value }))}>
              {['nursing','admission','progress','transfer','discharge','lab_followup','other'].map(t => (
                <option key={t} value={t} className="capitalize">{t.replace('_',' ')}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Note Content *</label>
            <textarea required className="input h-32 resize-none" placeholder="Enter nursing note..."
              value={noteForm.note_content} onChange={e => setNoteForm(f => ({ ...f, note_content: e.target.value }))} />
          </div>
          <div className="flex gap-3">
            <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>
              {saving ? <Spinner className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
              Save Note
            </button>
            <button type="button" className="btn-secondary" onClick={() => setShowNote(false)}>Cancel</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
