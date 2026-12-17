import useBusinessInfo from '../../hooks/useBusinessInfo'
import React, { useState, useMemo, useEffect, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api from '../../api/axios'
import CameraCapture from '../../components/CameraCapture'
import SignaturePad from '../../components/SignaturePad'
import LoadingSpinner from '../../components/LoadingSpinner'
import toast from 'react-hot-toast'
import { addDays, addWeeks, format } from 'date-fns'
import { displayEmail } from '../../utils/customerEmail'
import { analysePhoto, photoIssues, issueKey, loadFaceApi } from '../../utils/photoChecks'
import { saveDraft, loadDraft, clearDraft } from '../../utils/formDraft'
import { useAuth } from '../../context/AuthContext'

const PAYSTACK_PUBLIC_KEY = import.meta.env.VITE_PAYSTACK_PUBLIC_KEY || ''

const GHANA_REGIONS = {
  "Ahafo": ["Asunafo North","Asunafo South","Asutifi North","Asutifi South","Tano North","Tano South"],
  "Ashanti": ["Kumasi","Obuasi","Ejisu","Mampong","Bekwai","Asokore Mampong","Suame","Oforikrom","Kwabre East","Atwima Nwabiagya","Atwima Kwanwoma","Bosomtwe","Sekyere East","Sekyere South","Amansie Central","Amansie West","Adansi North","Adansi South","Asante Akim Central","Asante Akim North","Asante Akim South"],
  "Bono East": ["Techiman","Kintampo North","Kintampo South","Atebubu-Amantin","Nkoranza North","Nkoranza South","Pru East","Pru West","Sene East","Sene West"],
  "Bono": ["Sunyani","Berekum East","Berekum West","Dormaa Central","Dormaa East","Dormaa West","Jaman North","Jaman South","Tain","Wenchi"],
  "Central": ["Cape Coast","Kasoa","Winneba","Elmina","Awutu Senya East","Awutu Senya West","Mfantsiman","Agona East","Agona West","Assin Central","Assin Fosu","Assin North","Gomoa East","Gomoa West","Komenda-Edina-Eguafo-Abirem","Twifo Ati-Morkwa"],
  "Eastern": ["Koforidua","Nkawkaw","Suhum","Nsawam-Adoagyiri","Aburi","Akuapim North","Akuapim South","Birim Central","Birim North","Birim South","Akyemansa","Kwahu West","Kwahu East","Kwahu Afram Plains North","Kwahu Afram Plains South","Atiwa East","Atiwa West","Fanteakwa North","Fanteakwa South","Lower Manya Krobo","Upper Manya Krobo","Yilo Krobo"],
  "Greater Accra": ["Accra Metropolitan","Tema Metropolitan","Adenta","Ashaiman","Madina","Ga East","Ga West","Ga South","Ga Central","Ablekuma Central","Ablekuma North","Ablekuma West","Ayawaso Central","Ayawaso East","Ayawaso North","Ayawaso West Wuogon","Korle Klottey","Kpone Katamanso","Ningo-Prampram","Shai-Osudoku","Ledzokuku","Weija-Gbawe"],
  "North East": ["Nalerigu-Gambaga","Walewale","Bunkpurugu-Nakpayili","Chereponi","Yunyoo-Nasuan","East Mamprusi"],
  "Northern": ["Tamale Metropolitan","Sagnarigu","Yendi","Tolon","Kumbungu","Mion","Nanton","Savelugu","Karaga","Gushegu","Nanumba North","Nanumba South","Zabzugu","Tatale-Sanguli"],
  "Oti": ["Dambai","Jasikan","Kadjebi","Krachi East","Krachi West","Krachi Nchumuru","Nkwanta North","Nkwanta South"],
  "Savannah": ["Damongo","Salaga South","Salaga North","Bole","Sawla-Tuna-Kalba","West Gonja","Central Gonja","North Gonja","East Gonja"],
  "Upper East": ["Bolgatanga Municipal","Bawku Municipal","Navrongo","Pusiga","Talensi","Bongo","Kassena-Nankana West","Kassena-Nankana East","Garu","Tempane","Binduri","Builsa North","Builsa South"],
  "Upper West": ["Wa Municipal","Lawra","Nandom","Jirapa","Sissala East","Sissala West","Lambussie-Karni","Nadowli-Kaleo","Daffiama-Bussie-Issa"],
  "Volta": ["Ho Municipal","Hohoe","Keta Municipal","Kpando","Akatsi North","Akatsi South","North Tongu","South Tongu","Central Tongu","Afadzato South","Biakoye","Have","Adaklu","Agotime-Ziope","Ho West"],
  "Western North": ["Sefwi Wiawso","Bibiani-Anhwiaso-Bekwai","Juaboso","Aowin","Bodi","Akontombra","Suaman"],
  "Western": ["Sekondi-Takoradi Metropolitan","Tarkwa-Nsuaem","Shama","Ahanta West","Ellembelle","Nzema East","Effia-Kwesimintsim","Mpohor","Prestea-Huni Valley","Wassa Amenfi Central","Wassa Amenfi East","Wassa Amenfi West","Wassa East"],
}


const STEPS = ['Personal Info', 'Photos', 'Address & Income', 'Device & Plan']

// Every plan runs a fixed 4 months; the customer picks daily or weekly payments.
// (Same numbers as the server: backend/utils/planTerms.js)
const PLAN_MONTHS = 4
// Same numbers as backend/utils/planTerms.js.
const PLAN_PAYMENTS = { daily: 120, weekly: 17 }

// Edit mode: a photo already stored for this sale. Ghana Card images are hidden
// from DSRs for privacy, so they're marked ON_FILE instead of shown.
const ON_FILE = 'on_file'
const fileUrl = (p) => (!p || p === ON_FILE ? null : (p.startsWith('data:') || p.startsWith('http') ? p : `/uploads/${p.replace(/\\/g, '/').split('/').pop()}`))
function OnFile({ value }) {
  if (!value || (typeof value === 'string' && value.startsWith('data:'))) return null
  if (value === ON_FILE) {
    return <p className="text-xs text-green-700 bg-green-50 rounded-lg px-2.5 py-1.5 mb-2">✓ Already on file (hidden for privacy). Retake only if it's wrong.</p>
  }
  return (
    <div className="flex items-center gap-2 mb-2">
      <img src={fileUrl(value)} alt="" className="w-14 h-14 rounded-lg object-cover border border-gray-200" />
      <p className="text-xs text-gray-500">Current photo — retake below to replace it.</p>
    </div>
  )
}

const initForm = {
  // Step 1
  full_name: '', email: '', phone: '', ghana_card_id: '', password: '', confirm_password: '', agreed: false,
  adult: false, device_consent: false,
  // Step 2 - photos
  ghana_card_front: null, ghana_card_back: null, customer_photo: null, guarantor_photo: null, proof_of_income: null, signature: null,
  // Step 3
  occupation: '', income_amount: '', income_source: '',
  region: '', district: '', location: '', landmark: '', gps_address: '',
  guarantor_name: '', guarantor_phone: '', guarantor_ghana_card_id: '', guarantor_relationship: '',
  // Step 4
  device_id: '', device_model: '', device_price: '', serial_number: '', udid: '', down_payment: '', payment_frequency: 'daily', duration: PLAN_PAYMENTS.daily,
}

export default function StaffAddCustomer() {
  const navigate = useNavigate()
  // /staff/customers/:id/edit → correct a sale that's pending or was sent back.
  const { id: editId } = useParams()
  const editMode = !!editId
  const [loadingSale, setLoadingSale] = useState(editMode)
  const [reviewNote, setReviewNote] = useState('')
  const [step, setStep] = useState(1)
  const [form, setForm] = useState(initForm)
  const [errors, setErrors] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [availableDevices, setAvailableDevices] = useState([])
  const [devicesLoading, setDevicesLoading] = useState(false)
  const [enrolledStock, setEnrolledStock] = useState([])
  // The phone lists couldn't be loaded (no internet / server busy): show Refresh.
  const [phonesError, setPhonesError] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [lastTry, setLastTry] = useState(null) // last Refresh that still found no connection
  // An unfinished registration restored from this phone.
  const [restoredAt, setRestoredAt] = useState(null)
  const { user } = useAuth()
  const draftKey = `add-customer:${user?._id || 'me'}`
  const draftReady = useRef(false) // don't save until the old draft was checked
  // One id per registration attempt, re-sent on retries (see client_ref).
  const saleRefRef = useRef(
    (window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9-]/g, '')
  )
  const business = useBusinessInfo() // late fee for the consent text and preview
  const [sellMode, setSellMode] = useState('stock') // 'stock' | 'manual'

  // ── Photo checks (run on this phone) ─────────────────────────────────────────
  const PHOTO_FIELDS = ['ghana_card_front', 'ghana_card_back', 'customer_photo', 'guarantor_photo']
  const [photoResults, setPhotoResults] = useState({})   // field -> analysis
  const [photoChecking, setPhotoChecking] = useState({}) // field -> true while checking
  const [confirmedIssues, setConfirmedIssues] = useState([]) // issue keys the DSR said are fine
  const [camKeys, setCamKeys] = useState({})             // bump to reset a camera box
  const photoRuns = useRef({})
  const photoProblems = useMemo(() => photoIssues(photoResults), [photoResults])
  const [idWarnings, setIdWarnings] = useState(null)     // server warnings to confirm before saving

  // Start loading the face models when the DSR reaches the photos step.
  useEffect(() => {
    if (step === 2) loadFaceApi().catch(() => {})
  }, [step])

  const capturePhoto = (field, img) => {
    set(field, img)
    setConfirmedIssues((list) => list.filter((k) => !k.startsWith(`${field}:`)))
    const run = (photoRuns.current[field] || 0) + 1
    photoRuns.current[field] = run
    if (!img || !String(img).startsWith('data:image')) {
      setPhotoResults((r) => { const n = { ...r }; delete n[field]; return n })
      setPhotoChecking((c) => ({ ...c, [field]: false }))
      return
    }
    setPhotoChecking((c) => ({ ...c, [field]: true }))
    analysePhoto(img)
      .then((res) => {
        if (photoRuns.current[field] !== run) return // a newer photo replaced it
        setPhotoResults((r) => ({ ...r, [field]: res }))
      })
      .catch(() => {
        if (photoRuns.current[field] !== run) return
        setPhotoResults((r) => { const n = { ...r }; delete n[field]; return n })
      })
      .finally(() => {
        if (photoRuns.current[field] === run) setPhotoChecking((c) => ({ ...c, [field]: false }))
      })
  }

  const retakePhoto = (field) => {
    capturePhoto(field, null)
    setCamKeys((k) => ({ ...k, [field]: (k[field] || 0) + 1 }))
  }
  const confirmIssue = (issue) => setConfirmedIssues((list) => list.includes(issueKey(issue)) ? list : [...list, issueKey(issue)])

  // The phone lists from the server. null = couldn't load (no internet).
  const fetchPhones = () => Promise.all([
    api.get('/staff/devices').then(res => res.data?.data?.devices || res.data?.devices || []).catch(() => null),
    api.get('/staff/enrolled-stock').then(res => (res.data?.data || res.data)?.devices || []).catch(() => null),
  ])

  useEffect(() => {
    setDevicesLoading(true)
    Promise.all([fetchPhones(), editMode ? null : loadDraft(draftKey)])
      .then(async ([[catRaw, stockRaw], draft]) => {
        setPhonesError(catRaw === null || stockRaw === null)
        const cat = catRaw || []
        const stock = stockRaw || []
        setAvailableDevices(cat)
        if (!editMode) {
          setEnrolledStock(stock)
          const f = draft?.form
          if (f && (f.full_name || f.phone || f.ghana_card_id || PHOTO_FIELDS.some((k) => f[k]))) {
            // Put back the registration that wasn't finished (passwords are never kept).
            setForm({ ...initForm, ...f, password: '', confirm_password: '' })
            setStep(draft.step || 1)
            setSellMode(draft.sellMode || (stock.length > 0 ? 'stock' : 'manual'))
            if (draft.saleRef) saleRefRef.current = draft.saleRef
            for (const k of PHOTO_FIELDS) if (f[k] && String(f[k]).startsWith('data:image')) capturePhoto(k, f[k])
            setConfirmedIssues(draft.confirmedIssues || [])
            setRestoredAt(draft.saved_at || Date.now())
          } else {
            // Default to stock if any enrolled phones exist (or the list didn't load), else manual.
            setSellMode(stock.length > 0 || stockRaw === null ? 'stock' : 'manual')
          }
          draftReady.current = true
          return
        }
        // Edit mode: load the sale and fill the form with what was submitted.
        try {
          const res = await api.get(`/staff/customers/${editId}`)
          const { customer: c, plan } = res.data?.data || res.data
          const dev = plan?.device_id || {}
          const enrolled = !!dev?.agent?.enrolled
          // The sale's own phone isn't "in stock" any more — keep it selectable.
          setEnrolledStock(enrolled && !stock.some(d => d._id === dev._id)
            ? [{ _id: dev._id, model: dev.model, imei: dev.imei, online: true, price: dev.price, price_set_by_admin: !!dev.price_set_by_admin && dev.price > 0 }, ...stock]
            : stock)
          setSellMode(enrolled ? 'stock' : 'manual')
          setReviewNote(plan?.review_note || '')
          const ph = c.photos || {}
          setForm(f => ({
            ...f,
            full_name: c.full_name || '', email: displayEmail(c.email), phone: c.phone || '', ghana_card_id: c.ghana_card_id || '',
            password: '', confirm_password: '', agreed: true, adult: true, device_consent: true,
            ghana_card_front: ON_FILE, ghana_card_back: ON_FILE,
            customer_photo: ph.customer_photo || null, guarantor_photo: ph.guarantor_photo || null,
            signature: ph.signature || null, proof_of_income: c.proof_of_income || null,
            occupation: c.occupation || '', income_amount: c.income?.amount || '', income_source: c.income?.source || '',
            region: c.location?.region || '', district: c.location?.district || '', location: c.location?.town || '',
            landmark: c.location?.landmark || '', gps_address: c.location?.gps_address || '',
            guarantor_name: c.guarantor?.full_name || '', guarantor_phone: c.guarantor?.phone || '',
            guarantor_ghana_card_id: c.guarantor?.ghana_card_id || '', guarantor_relationship: c.guarantor?.relationship || '',
            device_id: enrolled ? dev._id : '', device_model: dev.model || '', device_price: plan?.total_price || dev.price || '',
            serial_number: dev.serial_number || '', udid: dev.udid || '',
            down_payment: plan?.down_payment || '',
            payment_frequency: PLAN_PAYMENTS[plan?.frequency] ? plan.frequency : 'daily',
            duration: PLAN_PAYMENTS[plan?.frequency] || PLAN_PAYMENTS.daily,
          }))
          if (!['pending', 'returned'].includes(plan?.status)) {
            toast.error('This sale has already been approved and can no longer be edited.')
            navigate(`/staff/customers/${editId}`)
          }
        } catch (err) {
          toast.error(err?.response?.data?.message || 'Could not load this sale')
          navigate('/staff/customers')
        } finally {
          setLoadingSale(false)
        }
      })
      .finally(() => setDevicesLoading(false))
  }, [editId]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (key, value) => setForm(f => ({ ...f, [key]: value }))

  // Keep the unfinished registration on this phone as the DSR goes (new sales).
  useEffect(() => {
    if (editMode || !draftReady.current) return undefined
    const t = setTimeout(() => {
      const { password, confirm_password, ...rest } = form // never store passwords
      saveDraft(draftKey, { form: rest, step, sellMode, saleRef: saleRefRef.current, confirmedIssues })
    }, 700)
    return () => clearTimeout(t)
  }, [form, step, sellMode, confirmedIssues]) // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh: load the phone lists again. Nothing typed or photographed is touched.
  const refresh = async () => {
    setRefreshing(true)
    try {
      const [cat, stock] = await fetchPhones()
      if (cat === null && stock === null) {
        // Said in the yellow box, not a pop-up: a pop-up would cover the Refresh button.
        setPhonesError(true)
        setLastTry(new Date())
        return
      }
      setLastTry(null)
      setPhonesError(cat === null || stock === null)
      if (cat) setAvailableDevices(cat)
      if (stock) {
        setEnrolledStock((old) => {
          // Keep the phone already picked, even if it's no longer in the list
          // (the server checks it again when the sale is sent).
          const picked = form.device_id && !stock.some((d) => d._id === form.device_id) && old.find((d) => d._id === form.device_id)
          if (picked && !editMode) toast(`The phone you picked (${picked.model}) is no longer in your stock list. Check with the office before registering.`, { duration: 8000 })
          return picked ? [picked, ...stock] : stock
        })
        if (!editMode && sellMode === 'manual' && !form.device_id && stock.length > 0 && enrolledStock.length === 0) setSellMode('stock')
      }
      toast.success('Updated. Everything you entered is still here.', { duration: 2500 })
    } finally {
      setRefreshing(false)
    }
  }

  // Throw the unfinished registration away and begin a new one.
  const startOver = () => {
    if (!window.confirm('Clear this registration and start a new one? Everything entered so far will be removed.')) return
    clearDraft(draftKey)
    setForm(initForm); setStep(1); setErrors({}); setPhotoResults({}); setConfirmedIssues([]); setRestoredAt(null)
    saleRefRef.current = (window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9-]/g, '')
  }
  const districts = form.region ? (GHANA_REGIONS[form.region] || []) : []

  // Payment preview calculations
  // The admin priced this phone (Enroll Stock, or the catalog) — DSR can't change it.
  const priceLocked = sellMode === 'stock'
    ? !!enrolledStock.find(d => d._id === form.device_id)?.price_set_by_admin
    : Number(availableDevices.find(d => d._id === form.device_id)?.price) > 0

  const preview = useMemo(() => {
    const price = Number(form.device_price) || 0
    const down = Number(form.down_payment) || 0
    const remaining = Math.max(0, price - down)
    const freq = form.payment_frequency
    const numPayments = PLAN_PAYMENTS[freq] || PLAN_PAYMENTS.daily

    let installmentAmount = 0
    let firstDueDate = null
    let finalDate = null

    if (price > 0 && remaining > 0) {
      installmentAmount = remaining / numPayments
      if (freq === 'daily') {
        firstDueDate = addDays(new Date(), 1)
        finalDate = addDays(new Date(), numPayments)
      } else {
        firstDueDate = addWeeks(new Date(), 1)
        finalDate = addWeeks(new Date(), numPayments)
      }
    }

    return { price, down, remaining, installmentAmount, numPayments, firstDueDate, finalDate }
  }, [form.device_price, form.down_payment, form.payment_frequency, form.duration])

  const validateStep = (s) => {
    const e = {}
    if (s === 1) {
      if (!form.full_name.trim()) e.full_name = 'Full name is required'
      // Email is optional (many customers have none) — only check it if given.
      if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) e.email = 'Enter a valid email or leave it blank'
      if (!form.phone.trim()) e.phone = 'Phone number is required'
      if (!form.ghana_card_id.trim()) e.ghana_card_id = 'Ghana Card ID is required'
      // Password is OPTIONAL. Only validate it when one is entered.
      if (form.password && form.password.length > 5) e.password = 'Password must be 5 characters or less'
      if (form.password && form.password !== form.confirm_password) e.confirm_password = 'Passwords do not match'
      if (!form.agreed) e.agreed = 'The customer must accept the Terms & Privacy Policy'
      if (!form.adult) e.adult = 'Hire purchase is only for customers aged 18 or older'
      if (!form.device_consent) e.device_consent = 'The customer must agree to how the phone is managed and to late fees'
    }
    if (s === 2) {
      if (!form.ghana_card_front) e.ghana_card_front = 'Ghana Card front photo is required'
      if (!form.ghana_card_back) e.ghana_card_back = 'Ghana Card back photo is required'
      if (!form.signature) e.signature = 'Customer signature is required'
      if (!form.customer_photo) e.customer_photo = 'Customer photo is required'
      if (!form.guarantor_photo) e.guarantor_photo = 'Guarantor photo is required'
      if (!form.proof_of_income) e.proof_of_income = 'Proof of income is required'
      for (const f of PHOTO_FIELDS) {
        if (e[f]) continue
        if (photoChecking[f]) { e[f] = 'Checking this photo — wait a moment.'; continue }
        const mine = photoProblems.filter((i) => i.field === f)
        const block = mine.find((i) => i.level === 'block')
        if (block) e[f] = block.message
        else if (mine.some((i) => i.level === 'warn' && !confirmedIssues.includes(issueKey(i)))) {
          e[f] = 'Retake this photo, or tap "It\'s correct" if it is right.'
        }
      }
    }
    if (s === 3) {
      if (!form.occupation.trim()) e.occupation = 'Occupation is required'
      if (!form.region) e.region = 'Region is required'
      if (!form.location.trim()) e.location = 'Location/Town is required'
      // Guarantor details are all required.
      if (!form.guarantor_name.trim()) e.guarantor_name = "Guarantor's full name is required"
      if (!form.guarantor_phone.trim()) e.guarantor_phone = "Guarantor's phone number is required"
      if (!form.guarantor_ghana_card_id.trim()) e.guarantor_ghana_card_id = "Guarantor's Ghana Card ID is required"
      if (!form.guarantor_relationship.trim()) e.guarantor_relationship = "Guarantor's relationship is required"
      const normCard = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
      if (!e.guarantor_ghana_card_id && normCard(form.guarantor_ghana_card_id) === normCard(form.ghana_card_id)) {
        e.guarantor_ghana_card_id = "This is the customer's own Ghana Card number. Enter the GUARANTOR's Ghana Card number."
      }
    }
    if (s === 4) {
      if (sellMode === 'stock') {
        if (!form.device_id) e.device_model = 'Pick a phone from enrolled stock'
      } else {
        if (!form.device_model) e.device_model = 'Select a device model'
      }
      if (form.device_model && (!priceLocked || !form.device_price || Number(form.device_price) <= 0)) {
        e.device_price = 'This phone has no price yet. Ask the admin to set its price.'
      }
      // A deposit is required. It's collected via Paystack after admin approval.
      const dp = Number(form.down_payment) || 0
      if (dp <= 0) e.down_payment = 'A deposit (down payment) is required'
      else if (dp >= Number(form.device_price)) {
        e.down_payment = 'Deposit must be less than device price'
      }
    }
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const nextStep = () => {
    if (validateStep(step)) setStep(s => Math.min(4, s + 1))
    else {
      const firstErr = document.querySelector('[data-error]')
      firstErr?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }
  const prevStep = () => setStep(s => Math.max(1, s - 1))

  const buildPayload = (paystackRef = null) => ({
    full_name: form.full_name,
    email: form.email,
    phone: form.phone,
    ghana_card_id: form.ghana_card_id,
    password: form.password,
    ghana_card_front: form.ghana_card_front,
    ghana_card_back: form.ghana_card_back,
    customer_photo: form.customer_photo,
    guarantor_photo: form.guarantor_photo,
    signature: form.signature,
    proof_of_income: form.proof_of_income,
    occupation: form.occupation,
    income_amount: form.income_amount,
    income_source: form.income_source,
    region: form.region,
    district: form.district,
    location: form.location,
    landmark: form.landmark,
    gps_address: form.gps_address,
    guarantor_name: form.guarantor_name,
    guarantor_phone: form.guarantor_phone,
    guarantor_ghana_card_id: form.guarantor_ghana_card_id,
    guarantor_relationship: form.guarantor_relationship,
    device_id: form.device_id || undefined,
    device_model: form.device_model,
    device_price: Number(form.device_price),
    serial_number: form.serial_number?.trim() || undefined,
    udid: form.udid?.trim() || undefined,
    down_payment: Number(form.down_payment),
    payment_frequency: form.payment_frequency,
    duration: Number(form.duration),
    down_payment_reference: paystackRef || undefined,
    // What the customer agreed to (stored with the sale as a consent record).
    consents: { terms: !!form.agreed, adult: !!form.adult, device_management: !!form.device_consent },
    // Same id on every retry of this registration, so the server never makes a duplicate.
    client_ref: saleRefRef.current,
    // Photo warnings the DSR confirmed were wrong alarms (flagged for the admin).
    photo_flags: photoProblems
      .filter((i) => i.level === 'warn' && confirmedIssues.includes(issueKey(i)))
      .map(({ field, code, message }) => ({ field, code, message })),
  })

  // Create the customer record. When called with a Paystack reference the backend
  // also records the down payment against the new plan.
  const saveCustomer = async (paystackRef = null) => {
    setSubmitting(true)
    try {
      // Photos make this a big upload: give a slow network up to 2 minutes.
      const res = await api.post('/staff/customers', buildPayload(paystackRef), { timeout: 120000 })
      await clearDraft(draftKey)
      draftReady.current = false
      toast.success('Sale registered! Waiting for admin approval — then collect the deposit via Paystack.', { duration: 6000 })
      const customerId = res.data?.data?.customer?._id || res.data?.customer?._id
      navigate(`/staff/customers/${customerId}`)
    } catch (err) {
      const d = err?.response?.data
      if (paystackRef) {
        // Payment already went through but registration failed — surface the
        // reference so the money is never lost. Staff can retry or refund with it.
        toast.error(
          `Payment succeeded (Ref: ${paystackRef}) but registration failed: ${d?.message || 'error'}. Save this reference and contact admin — do NOT collect again.`,
          { duration: 15000 }
        )
      } else if (d?.network) {
        toast.error(`${d.message} Tapping Register again is safe — it won't create a second customer.`, { duration: 9000 })
      } else {
        toast.error(d?.message || d?.errors?.[0]?.msg || 'Registration failed. Please check all fields and try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  // Flow: click Register → (pre-check) → register. No money is taken here: after
  // the admin approves, the DSR collects the deposit via Paystack on the
  // customer's page, which starts the plan and unlocks the phone.
  // Edit mode: save corrections and send the sale back to the admin's review.
  const saveCorrections = async () => {
    setSubmitting(true)
    try {
      const res = await api.put(`/staff/customers/${editId}`, buildPayload())
      toast.success(res.data?.message || 'Corrections submitted for review.', { duration: 6000 })
      navigate(`/staff/customers/${editId}`)
    } catch (err) {
      const d = err?.response?.data
      toast.error(d?.message || d?.errors?.[0]?.msg || 'Could not save the corrections.')
    } finally {
      setSubmitting(false)
    }
  }

  // Ghana Card / guarantor warnings from the server: the DSR confirms them.
  const askIdWarnings = (warnings, proceed) => {
    if (!warnings?.length) { proceed(); return }
    setIdWarnings({ list: warnings, proceed })
  }

  const handleSubmit = async () => {
    if (!validateStep(4)) return
    if (editMode) {
      setSubmitting(true)
      try {
        const r = await api.post('/staff/customers/precheck', {
          ids_only: true, exclude_customer_id: editId,
          ghana_card_id: form.ghana_card_id, guarantor_ghana_card_id: form.guarantor_ghana_card_id,
          phone: form.phone, guarantor_phone: form.guarantor_phone,
        })
        setSubmitting(false)
        askIdWarnings(r.data?.warnings, saveCorrections)
      } catch (err) {
        setSubmitting(false)
        toast.error(err?.response?.data?.message || 'Please fix the details and try again.')
      }
      return
    }

    // 1. Pre-check (unique email, device, etc.) so we fail fast on bad details.
    setSubmitting(true)
    let warnings = []
    try {
      const r = await api.post('/staff/customers/precheck', {
        ghana_card_id: form.ghana_card_id,
        guarantor_ghana_card_id: form.guarantor_ghana_card_id,
        guarantor_phone: form.guarantor_phone,
        email: form.email,
        phone: form.phone,
        device_id: form.device_id || undefined,
        device_model: form.device_model,
        device_price: Number(form.device_price),
        serial_number: form.serial_number?.trim() || undefined,
        udid: form.udid?.trim() || undefined,
        password: form.password,
        down_payment: Number(form.down_payment),
      })
      warnings = r.data?.warnings || []
    } catch (err) {
      setSubmitting(false)
      const d = err?.response?.data
      toast.error(d?.message || 'Please fix the details and try again.')
      return
    }
    setSubmitting(false)

    // 2. Register (no payment yet — the deposit is collected after approval).
    askIdWarnings(warnings, () => saveCustomer())
  }

  return (
    <div className="px-4 pb-24 lg:pb-8 pt-4 lg:max-w-5xl lg:mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <button
          onClick={() => navigate(-1)}
          className="p-2 rounded-xl hover:bg-gray-100 transition-colors"
        >
          <svg className="w-5 h-5 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-black text-gray-900">{editMode ? 'Correct Sale' : 'Register Customer'}</h1>
          <p className="text-xs text-gray-500">Step {step} of 4: {STEPS[step - 1]}</p>
        </div>
        <button type="button" onClick={refresh} disabled={refreshing}
          title="Reload the phone list. Nothing you entered is removed."
          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 bg-white text-sm font-semibold text-gray-700 disabled:opacity-60">
          <svg className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {phonesError && (
        <div className="mb-4 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
          <p className="font-semibold">Couldn't reach the office system (weak or no internet).</p>
          <p className="mt-0.5">Keep filling in the form: everything is saved on this phone. Tap <strong>Refresh</strong> when the network is back to load your phones.</p>
          {lastTry && <p className="mt-1 text-xs font-semibold">Tried again at {format(lastTry, 'HH:mm:ss')}: still no connection.</p>}
        </div>
      )}

      {!editMode && restoredAt && (
        <div className="mb-4 p-3 rounded-2xl bg-blue-50 border border-blue-200 text-sm text-blue-900 flex items-start justify-between gap-3">
          <p>We brought back the registration you hadn't finished ({format(new Date(restoredAt), 'dd MMM, HH:mm')}). Passwords are not kept: type them again.</p>
          <button type="button" onClick={startOver} className="shrink-0 font-bold text-blue-700 underline">Start over</button>
        </div>
      )}

      {editMode && reviewNote && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-2xl text-sm text-red-800">
          <span className="font-bold">Admin's note:</span> {reviewNote}
        </div>
      )}
      {editMode && loadingSale && (
        <div className="flex justify-center py-10"><LoadingSpinner size="lg" /></div>
      )}

      {/* Step Progress */}
      <div className="flex gap-1.5 mb-6">
        {STEPS.map((label, idx) => (
          <div key={label} className="flex-1">
            <div className={`h-1.5 rounded-full transition-all duration-300 ${idx + 1 <= step ? 'bg-orange-500' : 'bg-gray-200'}`} />
            <p className={`hidden lg:block text-[10px] font-semibold mt-1 text-center truncate ${idx + 1 <= step ? 'text-orange-600' : 'text-gray-400'}`}>
              {label}
            </p>
          </div>
        ))}
      </div>

      {/* STEP 1: Personal Info */}
      {step === 1 && (
        <div className="bg-white rounded-2xl shadow-sm p-5 lg:p-6">
          <h2 className="text-base font-bold text-gray-800 mb-4">Personal Information</h2>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <FormField label="Full Name" required error={errors.full_name}>
              <input
                type="text"
                value={form.full_name}
                onChange={(e) => set('full_name', e.target.value)}
                placeholder="Customer's full name"
                className={inputClass(errors.full_name)}
                autoCapitalize="words"
              />
            </FormField>

            <FormField label="Email Address (optional)" error={errors.email}>
              <input
                type="email"
                value={form.email}
                onChange={(e) => set('email', e.target.value)}
                placeholder="Leave blank if the customer has no email"
                className={inputClass(errors.email)}
                inputMode="email"
                autoCapitalize="none"
              />
            </FormField>

            <FormField label="Phone Number" required error={errors.phone}>
              <input
                type="tel"
                value={form.phone}
                onChange={(e) => set('phone', e.target.value)}
                placeholder="0244000000"
                className={inputClass(errors.phone)}
                inputMode="tel"
              />
            </FormField>

            <FormField label="Ghana Card ID" required error={errors.ghana_card_id}>
              <input
                type="text"
                value={form.ghana_card_id}
                onChange={(e) => set('ghana_card_id', e.target.value.toUpperCase())}
                placeholder="GHA-000000000-0"
                className={inputClass(errors.ghana_card_id)}
                autoCapitalize="characters"
              />
            </FormField>

            <FormField label="Password (optional, max 5 characters)" error={errors.password}>
              <div className="relative">
                <input
                  type="text"
                  value={form.password}
                  onChange={(e) => set('password', e.target.value.slice(0, 5))}
                  placeholder="5-char password"
                  maxLength={5}
                  className={inputClass(errors.password) + ' pr-16'}
                />
                <span className={`absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold ${form.password.length === 5 ? 'text-orange-500' : 'text-gray-400'}`}>
                  {form.password.length}/5
                </span>
              </div>
            </FormField>

            <FormField label="Confirm Password" error={errors.confirm_password}>
              <input
                type="text"
                value={form.confirm_password}
                onChange={(e) => set('confirm_password', e.target.value.slice(0, 5))}
                placeholder="Confirm password"
                maxLength={5}
                className={inputClass(errors.confirm_password)}
              />
            </FormField>
          </div>

          {/* Terms & Privacy agreement */}
          <div className="mt-5 pt-4 border-t border-gray-100">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={form.agreed}
                onChange={(e) => set('agreed', e.target.checked)}
                className="mt-0.5 w-5 h-5 rounded border-gray-300 text-orange-500 focus:ring-orange-500 flex-shrink-0"
              />
              <span className="text-sm text-gray-600">
                The customer has read and agrees to the{' '}
                <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-orange-600 font-semibold underline">Terms &amp; Agreement</a>{' '}
                and{' '}
                <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-orange-600 font-semibold underline">Privacy Policy</a>.
              </span>
            </label>
            {errors.agreed && <p className="text-xs text-red-500 mt-1.5">{errors.agreed}</p>}

            <label className="mt-3 flex items-start gap-3 cursor-pointer">
              <input type="checkbox" checked={form.adult} onChange={(e) => set('adult', e.target.checked)}
                className="mt-0.5 w-5 h-5 rounded border-gray-300 text-orange-500 focus:ring-orange-500 flex-shrink-0" />
              <span className="text-sm text-gray-600">The customer is <strong>18 years or older</strong> (checked on their Ghana Card).</span>
            </label>
            {errors.adult && <p className="text-xs text-red-500 mt-1.5">{errors.adult}</p>}

            <label className="mt-3 flex items-start gap-3 cursor-pointer">
              <input type="checkbox" checked={form.device_consent} onChange={(e) => set('device_consent', e.target.checked)}
                className="mt-0.5 w-5 h-5 rounded border-gray-300 text-orange-500 focus:ring-orange-500 flex-shrink-0" />
              <span className="text-sm text-gray-600">
                The customer understands and agrees that, until the phone is fully paid: it is <strong>locked</strong> if a
                payment is missed; its <strong>location</strong> is recorded; it is <strong>protected against reset</strong>;
                and {business.late_fee_per_day > 0
                  ? <>a <strong>late fee of GHS {Number(business.late_fee_per_day).toLocaleString()} per extra day</strong> is added after a missed due day</>
                  : <>no late fees are charged</>}. The phone is fully released when paid off.
              </span>
            </label>
            {errors.device_consent && <p className="text-xs text-red-500 mt-1.5">{errors.device_consent}</p>}
          </div>
        </div>
      )}

      {/* STEP 2: Photos */}
      {step === 2 && (
        <div className="bg-white rounded-2xl shadow-sm p-5 lg:p-6">
          <h2 className="text-base font-bold text-gray-800 mb-1">Photo Capture</h2>
          <p className="text-sm text-gray-500 mb-4">Ghana Card photos are required. Please ensure photos are clear and readable.</p>
          <p className="text-xs text-blue-800 bg-blue-50 rounded-xl px-3 py-2 mb-4">
            Each photo is checked on this phone: the FRONT must show the person's picture, the BACK must be the other side,
            and the guarantor must be a different person from the customer. Retake any photo the app flags.
          </p>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div data-error={errors.ghana_card_front}>
              <OnFile value={form.ghana_card_front} />
              <CameraCapture
                key={camKeys.ghana_card_front || 0}
                label="Ghana Card - Front"
                required
                onCapture={(img) => capturePhoto('ghana_card_front', img)}
              />
              <PhotoCheckNote checking={photoChecking.ghana_card_front} hasPhoto={String(form.ghana_card_front || '').startsWith('data:')}
                issues={photoProblems.filter((i) => i.field === 'ghana_card_front')} confirmed={confirmedIssues}
                onRetake={() => retakePhoto('ghana_card_front')} onConfirm={confirmIssue} />
              {errors.ghana_card_front && <p className="text-xs text-red-500 mt-1">{errors.ghana_card_front}</p>}
            </div>

            <div data-error={errors.ghana_card_back}>
              <OnFile value={form.ghana_card_back} />
              <CameraCapture
                key={camKeys.ghana_card_back || 0}
                label="Ghana Card - Back"
                required
                onCapture={(img) => capturePhoto('ghana_card_back', img)}
              />
              <PhotoCheckNote checking={photoChecking.ghana_card_back} hasPhoto={String(form.ghana_card_back || '').startsWith('data:')}
                issues={photoProblems.filter((i) => i.field === 'ghana_card_back')} confirmed={confirmedIssues}
                onRetake={() => retakePhoto('ghana_card_back')} onConfirm={confirmIssue} />
              {errors.ghana_card_back && <p className="text-xs text-red-500 mt-1">{errors.ghana_card_back}</p>}
            </div>

            <div data-error={errors.customer_photo}>
              <OnFile value={form.customer_photo} />
              <CameraCapture
                key={camKeys.customer_photo || 0}
                label="Customer Photo"
                required
                onCapture={(img) => capturePhoto('customer_photo', img)}
              />
              <PhotoCheckNote checking={photoChecking.customer_photo} hasPhoto={String(form.customer_photo || '').startsWith('data:')}
                issues={photoProblems.filter((i) => i.field === 'customer_photo')} confirmed={confirmedIssues}
                onRetake={() => retakePhoto('customer_photo')} onConfirm={confirmIssue} />
              {errors.customer_photo && <p className="text-xs text-red-500 mt-1">{errors.customer_photo}</p>}
            </div>

            <div data-error={errors.guarantor_photo}>
              <OnFile value={form.guarantor_photo} />
              <CameraCapture
                key={camKeys.guarantor_photo || 0}
                label="Guarantor Photo"
                required
                onCapture={(img) => capturePhoto('guarantor_photo', img)}
              />
              <PhotoCheckNote checking={photoChecking.guarantor_photo} hasPhoto={String(form.guarantor_photo || '').startsWith('data:')}
                issues={photoProblems.filter((i) => i.field === 'guarantor_photo')} confirmed={confirmedIssues}
                onRetake={() => retakePhoto('guarantor_photo')} onConfirm={confirmIssue} />
              {errors.guarantor_photo && <p className="text-xs text-red-500 mt-1">{errors.guarantor_photo}</p>}
            </div>
          </div>

          {/* Proof of Income - file upload */}
          <div className="mt-2 lg:col-span-2">
            <OnFile value={form.signature} />
            <SignaturePad
              label="Customer Signature"
              required
              onSign={(dataUrl) => set('signature', dataUrl)}
              onClear={() => set('signature', null)}
            />
            {errors.signature && <p className="text-xs text-red-500 mt-1">{errors.signature}</p>}
          </div>

          <div className="lg:col-span-2" data-error={errors.proof_of_income}>
            <label className="block text-sm font-semibold text-gray-700 mb-1.5">
              Proof of Income <span className="text-red-500">*</span>
            </label>
            {errors.proof_of_income && <p className="text-xs text-red-500 mb-1.5">{errors.proof_of_income}</p>}
            {form.proof_of_income ? (
              <div className="flex items-center gap-3 p-3 bg-orange-50 rounded-2xl border border-orange-200">
                <svg className="w-8 h-8 text-orange-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <div className="flex-1">
                  <p className="text-sm font-semibold text-orange-600">
                    {String(form.proof_of_income).startsWith('data:') ? 'Document uploaded' : 'Document on file — remove to upload a new one'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => set('proof_of_income', null)}
                  className="text-xs text-red-500 hover:text-red-700"
                >
                  Remove
                </button>
              </div>
            ) : (
              <label className="w-full h-24 border-2 border-dashed border-gray-300 rounded-2xl flex flex-col items-center justify-center cursor-pointer hover:border-orange-500 hover:bg-orange-50 transition-colors">
                <svg className="w-8 h-8 text-gray-400 mb-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
                <p className="text-xs text-gray-500">Upload payslip or bank statement</p>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files[0]
                    if (file) {
                      const reader = new FileReader()
                      reader.onloadend = () => set('proof_of_income', reader.result)
                      reader.readAsDataURL(file)
                    }
                  }}
                />
              </label>
            )}
          </div>
        </div>
      )}

      {/* STEP 3: Address & Income */}
      {step === 3 && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl shadow-sm p-5 lg:p-6">
            <h2 className="text-base font-bold text-gray-800 mb-4">Address & Income</h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <FormField label="Occupation" required error={errors.occupation}>
                <input
                  type="text"
                  value={form.occupation}
                  onChange={(e) => set('occupation', e.target.value)}
                  placeholder="e.g. Teacher, Trader, Engineer"
                  className={inputClass(errors.occupation)}
                  autoCapitalize="words"
                />
              </FormField>

              <div className="lg:col-span-1" />

              <FormField label="Income Amount (GHS)">
                <input
                  type="number"
                  value={form.income_amount}
                  onChange={(e) => set('income_amount', e.target.value)}
                  placeholder="Monthly income"
                  className={inputClass()}
                  inputMode="numeric"
                />
              </FormField>

              <FormField label="Income Source">
                <input
                  type="text"
                  value={form.income_source}
                  onChange={(e) => set('income_source', e.target.value)}
                  placeholder="e.g. Salary"
                  className={inputClass()}
                />
              </FormField>

              <FormField label="Region" required error={errors.region}>
                <select
                  value={form.region}
                  onChange={(e) => { set('region', e.target.value); set('district', '') }}
                  className={selectClass(errors.region)}
                >
                  <option value="">Select Region</option>
                  {Object.keys(GHANA_REGIONS).sort().map(r => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </FormField>

              <FormField label="District">
                <select
                  value={form.district}
                  onChange={(e) => set('district', e.target.value)}
                  className={selectClass()}
                  disabled={!form.region}
                >
                  <option value="">{form.region ? 'Select District' : 'Select Region first'}</option>
                  {districts.map(d => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </FormField>

              <FormField label="Location / Town" required error={errors.location}>
                <input
                  type="text"
                  value={form.location}
                  onChange={(e) => set('location', e.target.value)}
                  placeholder="Town or neighborhood"
                  className={inputClass(errors.location)}
                />
              </FormField>

              <FormField label="Landmark">
                <input
                  type="text"
                  value={form.landmark}
                  onChange={(e) => set('landmark', e.target.value)}
                  placeholder="Near church, school, etc."
                  className={inputClass()}
                />
              </FormField>

              <FormField label="GPS Address">
                <input
                  type="text"
                  value={form.gps_address}
                  onChange={(e) => set('gps_address', e.target.value)}
                  placeholder="GH-123-456"
                  className={inputClass()}
                />
              </FormField>
            </div>
          </div>

          <div className="bg-white rounded-2xl shadow-sm p-5 lg:p-6">
            <h3 className="text-sm font-bold text-gray-700 mb-4">Guarantor Information</h3>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div data-error={errors.guarantor_name}>
                <FormField label="Guarantor Full Name" required error={errors.guarantor_name}>
                  <input
                    type="text"
                    value={form.guarantor_name}
                    onChange={(e) => set('guarantor_name', e.target.value)}
                    placeholder="Guarantor's full name"
                    className={inputClass(errors.guarantor_name)}
                    autoCapitalize="words"
                  />
                </FormField>
              </div>

              <div data-error={errors.guarantor_ghana_card_id}>
                <FormField label="Guarantor Ghana Card ID" required error={errors.guarantor_ghana_card_id}>
                  <input
                    type="text"
                    value={form.guarantor_ghana_card_id}
                    onChange={(e) => set('guarantor_ghana_card_id', e.target.value.toUpperCase())}
                    placeholder="GHA-000000000-0"
                    className={inputClass(errors.guarantor_ghana_card_id)}
                    autoCapitalize="characters"
                  />
                </FormField>
              </div>

              <div data-error={errors.guarantor_phone}>
                <FormField label="Guarantor Phone" required error={errors.guarantor_phone}>
                  <input
                    type="tel"
                    value={form.guarantor_phone}
                    onChange={(e) => set('guarantor_phone', e.target.value)}
                    placeholder="Phone"
                    className={inputClass(errors.guarantor_phone)}
                  />
                </FormField>
              </div>

              <div data-error={errors.guarantor_relationship}>
                <FormField label="Relationship" required error={errors.guarantor_relationship}>
                  <input
                    type="text"
                    value={form.guarantor_relationship}
                    onChange={(e) => set('guarantor_relationship', e.target.value)}
                    placeholder="e.g. Spouse, Brother"
                    className={inputClass(errors.guarantor_relationship)}
                  />
                </FormField>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEP 4: Device & Plan */}
      {step === 4 && (
        <div className="lg:grid lg:grid-cols-5 lg:gap-6 lg:items-start">
          {/* Form col */}
          <div className="lg:col-span-3 space-y-4">
            <div className="bg-white rounded-2xl shadow-sm p-5 lg:p-6">
              <h2 className="text-base font-bold text-gray-800 mb-4">Device & Payment Plan</h2>

              <div className="space-y-4">
                {/* Sell mode: pick a pre-enrolled phone, or enter manually */}
                {enrolledStock.length > 0 && (
                  <div className="flex gap-2">
                    <button type="button"
                      onClick={() => { setSellMode('stock'); set('device_id', ''); set('device_model', ''); set('device_price', '') }}
                      className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border-2 transition-colors
                        ${sellMode === 'stock' ? 'border-orange-500 bg-orange-50 text-orange-600' : 'border-gray-200 text-gray-600'}`}>
                      From Enrolled Stock ({enrolledStock.length})
                    </button>
                    <button type="button"
                      onClick={() => { setSellMode('manual'); set('device_id', ''); set('device_model', ''); set('device_price', '') }}
                      className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border-2 transition-colors
                        ${sellMode === 'manual' ? 'border-orange-500 bg-orange-50 text-orange-600' : 'border-gray-200 text-gray-600'}`}>
                      Other phone
                    </button>
                  </div>
                )}

                {sellMode === 'stock' ? (
                  <>
                    <FormField label="Pick enrolled phone" required error={errors.device_model}>
                      {enrolledStock.length === 0 && phonesError ? (
                        <div className="px-4 py-3 border-2 border-amber-200 bg-amber-50 rounded-2xl text-sm text-amber-800 font-medium">
                          Couldn't load your phones (no internet).{' '}
                          <button type="button" onClick={refresh} disabled={refreshing} className="font-bold underline">{refreshing ? 'Refreshing…' : 'Refresh'}</button>
                          {' '}when the network is back. Nothing you entered will be lost.
                        </div>
                      ) : enrolledStock.length === 0 ? (
                        <div className="px-4 py-3 border-2 border-orange-200 bg-orange-50 rounded-2xl text-sm text-orange-700 font-medium">
                          No phones have been given to you yet. Ask the admin to assign phones to you (Enroll Stock → Give phones to DSR).
                        </div>
                      ) : (
                        <select
                          value={form.device_id}
                          onChange={(e) => {
                            const d = enrolledStock.find(i => i._id === e.target.value)
                            set('device_id', d ? d._id : '')
                            set('device_model', d ? d.model : '')
                            set('device_price', d?.price_set_by_admin ? String(d.price) : '')
                            set('serial_number', ''); set('udid', '')
                          }}
                          className={selectClass(errors.device_model)}
                        >
                          <option value="">Select a phone…</option>
                          {enrolledStock.map(d => (
                            <option key={d._id} value={d._id}>
                              {d.model}{d.imei ? ` · IMEI ${d.imei}` : d.device_code ? ` · ID …${d.device_code}` : ''}{d.price_set_by_admin ? ` — GHS ${Number(d.price).toLocaleString()}` : ''}{d.online ? '' : ' (offline)'}
                            </option>
                          ))}
                        </select>
                      )}
                    </FormField>
                  </>
                ) : (
                  <FormField label="Android Model" required error={errors.device_model}>
                    {devicesLoading ? (
                      <div className="flex items-center gap-2 px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm text-gray-400">
                        <LoadingSpinner size="sm" /> Loading available devices...
                      </div>
                    ) : availableDevices.length === 0 && phonesError ? (
                      <div className="px-4 py-3 border-2 border-amber-200 bg-amber-50 rounded-2xl text-sm text-amber-800 font-medium">
                        Couldn't load the phone models (no internet).{' '}
                        <button type="button" onClick={refresh} disabled={refreshing} className="font-bold underline">{refreshing ? 'Refreshing…' : 'Refresh'}</button>
                        {' '}when the network is back. Nothing you entered will be lost.
                      </div>
                    ) : availableDevices.length === 0 ? (
                      <div className="px-4 py-3 border-2 border-orange-200 bg-orange-50 rounded-2xl text-sm text-orange-700 font-medium">
                        No catalog devices. Ask admin to add devices first.
                      </div>
                    ) : (
                      <select
                        value={form.device_id || availableDevices.find(i => i.model === form.device_model)?._id || ''}
                        onChange={(e) => {
                          const d = availableDevices.find(i => i._id === e.target.value)
                          set('device_model', d ? d.model : '')
                          set('device_price', d && d.price > 0 ? String(d.price) : '')
                          set('device_id', d ? d._id : '')
                        }}
                        className={selectClass(errors.device_model)}
                      >
                        <option value="">Select Android Model</option>
                        {availableDevices.map(d => (
                          <option key={d._id} value={d._id}>
                            {d.model}{d.storage ? ` ${d.storage}` : ''}{d.color ? ` (${d.color})` : ''} — GHS {Number(d.price).toLocaleString()}
                          </option>
                        ))}
                      </select>
                    )}
                  </FormField>
                )}

                {/* The price always comes from the admin; the DSR never enters it. */}
                {form.device_model && (priceLocked ? (
                  <p className="text-xs text-gray-500 -mt-1">Price set by the admin — it can't be changed here.</p>
                ) : (
                  <div data-error={errors.device_price || 'no-price'} className="px-4 py-3 rounded-2xl border-2 border-amber-300 bg-amber-50 text-sm text-amber-800 font-medium">
                    This phone has no price yet. Ask the admin to set its price in Enroll Stock (or Devices), then pick it again.
                  </div>
                ))}

                {form.device_model && (
                  <div className="flex items-center gap-3 p-3 bg-orange-50 rounded-2xl border border-orange-200">
                    <svg className="w-8 h-8 text-orange-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                    </svg>
                    <div>
                      <p className="font-bold text-orange-500">{form.device_model}</p>
                      <p className="text-sm text-orange-500">{Number(form.device_price) > 0 ? `GHS ${Number(form.device_price).toLocaleString()}` : 'No price yet'}</p>
                    </div>
                  </div>
                )}

                <FormField label="Deposit / Down Payment (GHS)" required error={errors.down_payment}>
                  <input
                    type="number"
                    value={form.down_payment}
                    onChange={(e) => set('down_payment', e.target.value)}
                    placeholder="Deposit — paid via Paystack after approval"
                    className={inputClass(errors.down_payment)}
                    inputMode="numeric"
                    min="0"
                    max={form.device_price}
                  />
                </FormField>

                {sellMode === 'stock' ? (
                  <div className="bg-green-50 border border-green-200 rounded-2xl p-3 text-xs text-green-800">
                    ✓ This phone is already enrolled &amp; locked — no serial/IMEI needed. It links to this customer on registration.
                  </div>
                ) : (
                  <>
                    <FormField label="Phone Serial Number" error={errors.serial_number}>
                      <input
                        type="text"
                        value={form.serial_number}
                        onChange={(e) => set('serial_number', e.target.value.trim())}
                        placeholder="e.g. C39XKT1JQ1GH"
                        className={inputClass(errors.serial_number)}
                        autoCapitalize="characters"
                      />
                      <p className="text-xs text-gray-400 mt-1">From the phone: Settings → About phone → Status, or dial *#06#.</p>
                    </FormField>

                    <FormField label="Device IMEI" error={errors.udid}>
                      <input
                        type="text"
                        value={form.udid}
                        onChange={(e) => set('udid', e.target.value.trim())}
                        placeholder="e.g. 356938035643809"
                        className={inputClass(errors.udid)}
                        inputMode="numeric"
                      />
                      <p className="text-xs text-gray-400 mt-1">Dial *#06# on the phone to see the IMEI.</p>
                    </FormField>
                  </>
                )}

                <FormField label={`How the customer pays (${PLAN_MONTHS}-month plan)`}>
                  <div className="grid grid-cols-2 gap-2">
                    {['daily', 'weekly'].map(freq => (
                      <button
                        key={freq}
                        type="button"
                        onClick={() => {
                          set('payment_frequency', freq)
                          set('duration', PLAN_PAYMENTS[freq])
                        }}
                        className={`py-3 px-2 rounded-2xl border-2 text-sm font-semibold capitalize transition-all
                          ${form.payment_frequency === freq
                            ? 'border-orange-500 bg-orange-50 text-orange-600'
                            : 'border-gray-200 text-gray-600 hover:border-gray-300'
                          }`}
                      >
                        {freq}
                      </button>
                    ))}
                  </div>
                </FormField>

                {/* Breakdown of the fixed 4-month plan for the chosen frequency */}
                <div className="p-3 rounded-2xl bg-gray-50 border border-gray-200 text-sm text-gray-700">
                  <span className="font-semibold">{PLAN_MONTHS} months</span> ={' '}
                  <span className="font-semibold">{PLAN_PAYMENTS[form.payment_frequency]} {form.payment_frequency === 'daily' ? 'daily' : 'weekly'} payments</span>
                  {preview.installmentAmount > 0 && (
                    <> of <span className="font-bold text-orange-600">GHS {preview.installmentAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></>
                  )}
                  {preview.installmentAmount > 0 ? '' : <span className="text-gray-400"> — enter the price and deposit to see the amount</span>}
                </div>
              </div>
            </div>

            {/* Mobile-only payment preview */}
            {form.device_model && Number(form.down_payment) > 0 && (
              <div className="lg:hidden bg-white rounded-2xl border-2 border-orange-200 p-4 space-y-2.5">
                <h3 className="text-sm font-bold text-gray-800 mb-3">Payment Preview</h3>
                <PaymentPreviewRows preview={preview} frequency={form.payment_frequency} lateFee={business.late_fee_per_day} />
              </div>
            )}
          </div>

          {/* Desktop sticky preview col */}
          <div className="hidden lg:block lg:col-span-2">
            <div className="sticky top-4 bg-white rounded-2xl border-2 border-orange-200 p-5 space-y-3">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-8 h-8 rounded-xl bg-orange-100 flex items-center justify-center">
                  <svg className="w-4 h-4 text-orange-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                  </svg>
                </div>
                <h3 className="text-sm font-bold text-gray-800">Payment Preview</h3>
              </div>
              {form.device_model && Number(form.down_payment) > 0 ? (
                <PaymentPreviewRows preview={preview} frequency={form.payment_frequency} lateFee={business.late_fee_per_day} />
              ) : (
                <div className="py-6 text-center">
                  <p className="text-sm text-gray-400">Select a device and enter a down payment to see the payment breakdown.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Navigation Buttons — inline at the end of the form (never overlaps content) */}
      <div className="mt-6 pt-4 border-t border-gray-100 lg:border-0 lg:pt-0 lg:mt-5 flex gap-3 lg:max-w-3xl">
        {step > 1 && (
          <button
            type="button"
            onClick={prevStep}
            className="flex-1 py-3.5 border-2 border-gray-200 rounded-2xl text-gray-700 font-bold text-sm hover:bg-gray-50 transition-colors"
          >
            ← Back
          </button>
        )}
        {step < 4 ? (
          <button
            type="button"
            onClick={nextStep}
            className="flex-1 py-3.5 bg-orange-600 text-white font-bold text-sm rounded-2xl hover:bg-orange-600 active:scale-95 transition-all"
          >
            Continue →
          </button>
        ) : (
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="flex-1 py-3.5 bg-orange-600 text-white font-bold text-sm rounded-2xl
                       hover:bg-orange-600 disabled:opacity-60 flex items-center justify-center gap-2
                       active:scale-95 transition-all"
          >
            {submitting ? (
              <>
                <LoadingSpinner size="sm" color="white" />
                {editMode ? 'Saving...' : 'Registering...'}
              </>
            ) : (
              editMode ? 'Resubmit for review ✓' : 'Register Customer ✓'
            )}
          </button>
        )}
      </div>

      {/* Ghana Card / guarantor warnings from the server: confirm or go back. */}
      {idWarnings && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center px-4">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl">
            <p className="text-lg font-black text-gray-900">Please check before saving</p>
            <div className="mt-3 space-y-2">
              {idWarnings.list.map((w) => (
                <p key={w.code} className="text-sm text-amber-900 bg-amber-50 rounded-xl px-3 py-2">⚠️ {w.message}</p>
              ))}
            </div>
            <p className="mt-3 text-xs text-gray-500">If you continue, the admin will see these warnings when reviewing the sale.</p>
            <button type="button" onClick={() => setIdWarnings(null)}
              className="mt-4 w-full py-3 rounded-2xl bg-orange-600 text-white font-bold">Go back and fix it</button>
            <button type="button" onClick={() => { const go = idWarnings.proceed; setIdWarnings(null); go() }}
              className="mt-2 w-full py-3 rounded-2xl border border-gray-200 text-gray-700 font-semibold">It's correct — continue</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Result of the photo checks under a camera box: checking / OK / problems. */
function PhotoCheckNote({ checking, hasPhoto, issues, confirmed, onRetake, onConfirm }) {
  if (checking) {
    return <p className="mt-2 text-xs font-semibold text-gray-500">Checking photo…</p>
  }
  if (!hasPhoto) return null
  if (!issues.length) {
    return <p className="mt-2 text-xs font-semibold text-green-700">✓ Photo looks right</p>
  }
  return (
    <div className="mt-2 space-y-2">
      {issues.map((i) => {
        const ok = confirmed.includes(`${i.field}:${i.code}`)
        return (
          <div key={i.code} className={`rounded-xl px-3 py-2 text-xs ${i.level === 'block' ? 'bg-red-50 text-red-800' : ok ? 'bg-gray-50 text-gray-500' : 'bg-amber-50 text-amber-900'}`}>
            <p className="font-semibold">{i.level === 'block' ? '⛔ ' : '⚠️ '}{i.message}</p>
            {ok ? (
              <p className="mt-1">You said this photo is correct — the admin will check it.</p>
            ) : (
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={onRetake}
                  className="px-3 py-1.5 rounded-lg bg-orange-600 text-white font-bold">Retake</button>
                {i.level === 'warn' && (
                  <button type="button" onClick={() => onConfirm(i)}
                    className="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-700 font-semibold bg-white">It's correct</button>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function FormField({ label, required, error, children }) {
  return (
    <div data-error={error || undefined}>
      <label className="block text-sm font-semibold text-gray-700 mb-1.5">
        {label} {required && <span className="text-red-500">*</span>}
      </label>
      {children}
      {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
    </div>
  )
}

function PreviewRow({ label, value, highlight, bold }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm text-gray-600">{label}</span>
      <span className={`text-sm font-semibold ${highlight ? 'text-red-600' : bold ? 'text-orange-500 text-base font-bold' : 'text-gray-800'}`}>
        {value}
      </span>
    </div>
  )
}

function PaymentPreviewRows({ preview, frequency, lateFee = 0 }) {
  return (
    <div className="space-y-2.5">
      <PreviewRow label="Total Price" value={`GHS ${preview.price.toLocaleString()}`} />
      <PreviewRow label="Down Payment" value={`GHS ${preview.down.toLocaleString()}`} />
      <PreviewRow label="Remaining Balance" value={`GHS ${preview.remaining.toLocaleString()}`} highlight />
      <div className="border-t border-gray-100 my-1" />
      <PreviewRow
        label={`Installment per ${frequency.replace('ly', '')}`}
        value={`GHS ${preview.installmentAmount.toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
        bold
      />
      <PreviewRow label="Number of Payments" value={`${preview.numPayments} payments`} />
      {preview.firstDueDate && (
        <PreviewRow label="First Due Date" value={format(preview.firstDueDate, 'dd MMM yyyy')} />
      )}
      {preview.finalDate && (
        <PreviewRow label="Final Payment Date" value={format(preview.finalDate, 'dd MMM yyyy')} />
      )}
      {lateFee > 0 && (
        <p className="pt-2 text-xs text-gray-600 border-t border-gray-100">
          Late fee: <span className="font-semibold">GHS {Number(lateFee).toLocaleString()} per extra day</span> after a missed due day. No other fees.
        </p>
      )}
    </div>
  )
}

const inputClass = (error) =>
  `w-full px-4 py-3 border-2 rounded-2xl text-sm focus:outline-none focus:border-orange-500 bg-white min-h-[48px] ${error ? 'border-red-400' : 'border-gray-200'}`

const selectClass = (error) =>
  `w-full px-4 py-3 border-2 rounded-2xl text-sm focus:outline-none focus:border-orange-500 bg-white min-h-[48px] ${error ? 'border-red-400' : 'border-gray-200'}`
