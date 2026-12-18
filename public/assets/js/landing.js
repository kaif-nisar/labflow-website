/* =========================================================================
   LabFlow landing page behaviour
   - Works without GSAP/Lenis (CDN failure or reduced motion): content stays
     visible, tabs/carousel/forms keep working, only the motion is skipped.
   Sections: 0 helpers · 1 smooth scroll · 2 nav & scroll UI · 3 dialogs
   4 demo form · 5 pricing · 6 FAQ · 7 carousel · 8 showcase · 9 motion
   10 pointer effects · 11 hero 3D · boot
   ========================================================================= */
(() => {
  'use strict';

  /* ---------- 0. HELPERS ---------- */
  const doc = document;
  const root = doc.documentElement;
  const CONFIG = Object.assign(
    { demoEndpoint: '/api/v1/user/demo-request', whatsappNumber: '', phoneDisplay: '', phoneHref: '' },
    window.LABFLOW_CONFIG || {}
  );
  const mq = (q) => window.matchMedia(q);
  const reduceMotion = mq('(prefers-reduced-motion: reduce)');
  const finePointer = mq('(hover: hover) and (pointer: fine)');
  const desktop = mq('(min-width: 1024px)');
  const $ = (sel, ctx = doc) => ctx.querySelector(sel);
  const $$ = (sel, ctx = doc) => Array.from(ctx.querySelectorAll(sel));
  const hasGSAP = () => typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined';
  const navHeight = () => ($('#site-nav')?.offsetHeight || 64);
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  let lenis = null;

  const PLAN_LABELS = { basic: 'Basic (₹299/month + GST)', pro: 'Pro (₹999/month + GST)', 'not-sure': 'Not sure yet' };

  function toast(message, type = 'success') {
    const wrap = $('[data-toasts]');
    if (!wrap || !message) return;
    const el = doc.createElement('div');
    el.className = `toast${type === 'error' ? ' toast--error' : ''}`;
    el.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#i-${type === 'error' ? 'circle-alert' : 'circle-check'}"/></svg>`;
    const text = doc.createElement('span');
    text.textContent = message;
    el.append(text);
    wrap.append(el);
    requestAnimationFrame(() => el.classList.add('is-in'));
    setTimeout(() => {
      el.classList.remove('is-in');
      setTimeout(() => el.remove(), 300);
    }, 4500);
  }

  /* ---------- 1. SMOOTH SCROLL (Lenis) + ANCHORS ---------- */
  function initLenis() {
    if (reduceMotion.matches || typeof window.Lenis === 'undefined') return;
    lenis = new window.Lenis({ duration: 1.1, smoothWheel: true, wheelMultiplier: 1 });
    if (hasGSAP()) {
      lenis.on('scroll', window.ScrollTrigger.update);
      window.gsap.ticker.add((time) => lenis.raf(time * 1000));
      window.gsap.ticker.lagSmoothing(0);
    } else {
      const raf = (t) => { lenis.raf(t); requestAnimationFrame(raf); };
      requestAnimationFrame(raf);
    }
  }

  function scrollToY(y) {
    if (lenis) lenis.scrollTo(y, { duration: 1.1 });
    else window.scrollTo({ top: y, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  }

  function scrollToTarget(target, { focus = true } = {}) {
    const el = typeof target === 'string' ? doc.querySelector(target) : target;
    if (!el) return;
    const y = el.getBoundingClientRect().top + window.scrollY - navHeight() - 8;
    scrollToY(Math.max(0, y));
    if (focus) {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
  }

  function initAnchors() {
    doc.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a || a.hasAttribute('data-demo-open') || a.hasAttribute('data-menu-link')) return;
      const hash = a.getAttribute('href');
      if (hash.length < 2) return;
      const target = doc.getElementById(hash.slice(1));
      if (!target) return;
      e.preventDefault();
      history.pushState(null, '', hash);
      scrollToTarget(target);
    });
  }

  /* ---------- 2. NAV + SCROLL-DRIVEN UI ---------- */
  function initScrollUI() {
    const nav = $('#site-nav');
    const bar = $('.scroll-progress__bar');
    const toTop = $('[data-to-top]');
    const mobileCta = $('[data-mobile-cta]');
    const hero = $('.hero');
    let lastY = window.scrollY;
    let ticking = false;
    let ctaBlocked = 0; // >0 while the demo section or footer is on screen

    const update = () => {
      ticking = false;
      const y = window.scrollY;
      const max = root.scrollHeight - window.innerHeight;
      if (bar) bar.style.transform = `scaleX(${max > 0 ? clamp(y / max, 0, 1) : 0})`;
      if (nav) {
        nav.classList.toggle('is-scrolled', y > 16);
        const delta = y - lastY;
        const focusInNav = nav.contains(doc.activeElement);
        if (delta > 6 && y > 200 && !focusInNav && !root.classList.contains('has-dialog')) nav.classList.add('is-hidden');
        else if (delta < -6 || y < 200) nav.classList.remove('is-hidden');
        if (Math.abs(delta) > 6) lastY = y;
      }
      let ctaShown = false;
      if (mobileCta) {
        const pastHero = hero ? y > hero.offsetHeight * 0.6 : y > 400;
        const show = pastHero && ctaBlocked === 0 && !root.classList.contains('has-dialog');
        mobileCta.classList.toggle('is-visible', show);
        mobileCta.toggleAttribute('inert', !show);
        ctaShown = show && !desktop.matches;
      }
      if (toTop) {
        // on phones the sticky demo bar takes the bottom edge, so back-to-top waits until it hides
        const showTop = y > window.innerHeight * 1.2 && !ctaShown;
        toTop.classList.toggle('is-visible', showTop);
        toTop.toggleAttribute('inert', !showTop);
      }
    };
    const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    nav?.addEventListener('focusin', () => nav.classList.remove('is-hidden'));
    toTop?.addEventListener('click', () => {
      scrollToY(0);
      $('.skip-link')?.focus({ preventScroll: true });
    });

    // hide the sticky mobile CTA where it would duplicate or cover content
    const blockers = [$('#book-demo'), $('.footer')].filter(Boolean);
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        en.target.__blocking = en.isIntersecting;
      });
      ctaBlocked = blockers.filter((b) => b.__blocking).length;
      onScroll();
    });
    blockers.forEach((b) => io.observe(b));

    // active nav link for the section in view
    const links = $$('[data-nav-link]');
    const byId = new Map(links.map((a) => [a.getAttribute('href').slice(1), a]));
    const sectionIO = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        links.forEach((l) => { l.classList.remove('is-active'); l.removeAttribute('aria-current'); });
        const link = byId.get(en.target.id);
        if (link) { link.classList.add('is-active'); link.setAttribute('aria-current', 'true'); }
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    $$('main > section[id]').forEach((s) => sectionIO.observe(s));

    update();
  }

  /* ---------- 3. DIALOGS (mobile menu + demo modal) ---------- */
  const openDialogs = new Set();

  function openDialog(dlg, trigger) {
    if (!dlg || dlg.open) return;
    dlg.__trigger = trigger || doc.activeElement;
    dlg.showModal();
    openDialogs.add(dlg);
    root.classList.add('has-dialog');
    lenis?.stop();
    if (trigger?.hasAttribute('aria-expanded')) trigger.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => requestAnimationFrame(() => dlg.classList.add('is-open')));
  }

  function closeDialog(dlg, after) {
    if (!dlg || !dlg.open) { after?.(); return; }
    dlg.classList.remove('is-open');
    const finish = () => {
      dlg.close();
      openDialogs.delete(dlg);
      if (!openDialogs.size) { root.classList.remove('has-dialog'); lenis?.start(); }
      const trigger = dlg.__trigger;
      if (trigger?.hasAttribute('aria-expanded')) trigger.setAttribute('aria-expanded', 'false');
      if (after) after();
      else if (trigger && doc.contains(trigger) && trigger.offsetParent !== null) trigger.focus({ preventScroll: true });
    };
    if (reduceMotion.matches) finish(); else setTimeout(finish, 220);
  }

  function wireDialog(dlg, { closeOnBackdrop = false } = {}) {
    if (!dlg) return;
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(dlg); }); // Esc animates out
    if (closeOnBackdrop) dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDialog(dlg); });
  }

  function initMenu() {
    const menu = $('#mobile-menu');
    const openBtn = $('[data-menu-open]');
    if (!menu || !openBtn) return;
    wireDialog(menu);
    openBtn.addEventListener('click', () => openDialog(menu, openBtn));
    $('[data-menu-close]', menu)?.addEventListener('click', () => closeDialog(menu));
    $$('[data-menu-link]', menu).forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const hash = a.getAttribute('href');
        closeDialog(menu, () => { history.pushState(null, '', hash); scrollToTarget(hash); });
      });
    });
    desktop.addEventListener('change', (e) => { if (e.matches) closeDialog(menu); });
  }

  /* ---------- 4. DEMO FORM ---------- */
  const todayISO = (offsetDays = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const normalizeMobile = (value) => {
    let d = String(value || '').replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return d;
  };
  const formatDate = (iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  };
  const formatTime = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  };
  const NAME_RE = /^[\p{L}\p{M} .'-]+$/u;

  const RULES = {
    fullName: (v) => {
      v = v.trim();
      if (!v) return 'Enter your full name.';
      if (v.length < 2) return 'Your name looks too short.';
      if (!NAME_RE.test(v)) return 'Use letters only in your name.';
      return '';
    },
    mobile: (v) => {
      if (!v.trim()) return 'Enter your mobile number.';
      if (!/^[6-9]\d{9}$/.test(normalizeMobile(v))) return 'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8 or 9.';
      return '';
    },
    businessName: (v) => (!v.trim() ? 'Enter your lab, clinic or business name.' : v.trim().length < 2 ? 'This name looks too short.' : ''),
    city: (v) => (!v.trim() ? 'Enter your city.' : !NAME_RE.test(v.trim()) || v.trim().length < 2 ? 'Enter a valid city name.' : ''),
    plan: (v) => (PLAN_LABELS[v] ? '' : 'Choose the plan you are interested in.'),
    preferredDate: (v) => {
      if (!v) return 'Choose a preferred date.';
      if (v < todayISO()) return 'Choose today or a later date.';
      if (v > todayISO(60)) return 'Choose a date within the next 60 days.';
      return '';
    },
    preferredTime: (v, form) => {
      if (!v) return 'Choose a preferred time.';
      if (form.elements.preferredDate.value === todayISO() && Number(v.split(':')[0]) <= new Date().getHours()) {
        return 'That time has passed today. Choose a later time or another day.';
      }
      return '';
    },
    message: (v) => (v.length > 500 ? 'Keep your message under 500 characters.' : ''),
  };
  const FIELD_ORDER = Object.keys(RULES);

  function prefixIds(fragment, prefix) {
    $$('[id]', fragment).forEach((el) => { el.id = prefix + el.id; });
    $$('label[for]', fragment).forEach((el) => el.setAttribute('for', prefix + el.getAttribute('for')));
    ['aria-describedby', 'aria-labelledby', 'aria-controls'].forEach((attr) => {
      $$(`[${attr}]`, fragment).forEach((el) => {
        el.setAttribute(attr, el.getAttribute(attr).split(/\s+/).map((id) => prefix + id).join(' '));
      });
    });
  }

  function createDemoForm(slot, { source, onDone }) {
    const tpl = $('#tpl-demo-form');
    if (!slot || !tpl) return null;
    const frag = tpl.content.cloneNode(true);
    prefixIds(frag, `${source}-`);
    slot.append(frag);

    const form = $('[data-demo-form]', slot);
    const success = $('[data-demo-success]', slot);
    const summary = $('[data-error-summary]', form);
    const submit = $('[data-submit]', form);
    const submitLabel = $('[data-submit-label]', form);
    const count = $(`#${source}-message-count`, form);
    const touched = new Set();
    let busy = false;

    form.elements.preferredDate.min = todayISO();
    form.elements.preferredDate.max = todayISO(60);

    const errorEl = (name) => $(`#${source}-${name}-error`, form);
    const setError = (name, message) => {
      const field = form.elements[name];
      const el = errorEl(name);
      if (el) el.textContent = message;
      if (message) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
    };
    const validate = (name) => {
      const message = RULES[name](form.elements[name].value, form);
      setError(name, message);
      return message;
    };
    const validateAll = () => FIELD_ORDER.map((name) => ({ name, message: validate(name) })).filter((e) => e.message);

    const hideSummary = () => { summary.hidden = true; $('ul', summary).replaceChildren(); };
    const showSummary = (title, errors, extra) => {
      $('.form-summary__title', summary).textContent = title;
      const list = $('ul', summary);
      list.replaceChildren();
      errors.forEach(({ name, message }) => {
        const li = doc.createElement('li');
        const a = doc.createElement('a');
        a.href = `#${source}-${name}`;
        a.textContent = message;
        a.addEventListener('click', (e) => { e.preventDefault(); form.elements[name].focus(); });
        li.append(a);
        list.append(li);
      });
      summary.querySelector('.wa-fallback')?.remove();
      if (extra) summary.append(extra);
      summary.hidden = false;
      summary.focus();
    };

    // inline validation: after the first blur, then live while a field is invalid
    FIELD_ORDER.forEach((name) => {
      const field = form.elements[name];
      field.addEventListener('blur', () => {
        if (name === 'mobile' && /^[6-9]\d{9}$/.test(normalizeMobile(field.value))) field.value = normalizeMobile(field.value);
        if (field.value || touched.has(name)) { touched.add(name); validate(name); }
      });
      field.addEventListener(field.tagName === 'SELECT' || field.type === 'date' ? 'change' : 'input', () => {
        if (field.getAttribute('aria-invalid') === 'true') validate(name);
        if (name === 'preferredDate' && form.elements.preferredTime.value) validate('preferredTime');
      });
    });
    form.elements.mobile.addEventListener('input', (e) => {
      const el = e.target; // keep only digits, + and spaces while typing
      const clean = el.value.replace(/[^\d+\s-]/g, '');
      if (clean !== el.value) el.value = clean;
    });
    form.elements.message.addEventListener('input', () => { if (count) count.textContent = `${form.elements.message.value.length} / 500`; });

    const setBusy = (on) => {
      busy = on;
      submit.setAttribute('aria-busy', String(on));
      submit.disabled = on;
      form.setAttribute('aria-busy', String(on));
      submitLabel.textContent = on ? 'Booking your demo…' : 'Book my free demo';
    };

    const payloadFromForm = () => ({
      fullName: form.elements.fullName.value.trim().replace(/\s+/g, ' '),
      mobile: normalizeMobile(form.elements.mobile.value),
      businessName: form.elements.businessName.value.trim().replace(/\s+/g, ' '),
      city: form.elements.city.value.trim().replace(/\s+/g, ' '),
      plan: form.elements.plan.value,
      preferredDate: form.elements.preferredDate.value,
      preferredTime: form.elements.preferredTime.value,
      message: form.elements.message.value.trim(),
      website: form.elements.website.value,
      source: `landing-${source}`,
    });

    const whatsappLink = (p) => {
      if (!CONFIG.whatsappNumber) return null;
      const lines = [
        'Hi LabFlow, I would like to book a free demo.',
        `Name: ${p.fullName}`,
        `Mobile: +91 ${p.mobile}`,
        `Lab / clinic: ${p.businessName}`,
        `City: ${p.city}`,
        `Plan: ${PLAN_LABELS[p.plan] || p.plan}`,
        `Preferred slot: ${formatDate(p.preferredDate)}, ${formatTime(p.preferredTime)}`,
      ];
      if (p.message) lines.push(`Message: ${p.message}`);
      const a = doc.createElement('a');
      a.className = 'wa-fallback';
      a.href = `https://wa.me/${CONFIG.whatsappNumber}?text=${encodeURIComponent(lines.join('\n'))}`;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-message-circle"/></svg>';
      a.append(doc.createTextNode('Send this request on WhatsApp'));
      return a;
    };

    const showSuccess = (p, duplicate) => {
      const first = p.fullName.split(' ')[0];
      $('[data-success-text]', success).textContent = duplicate
        ? `Thanks, ${first}. We already have your demo request and will call you on +91 ${p.mobile} shortly.`
        : `Thanks, ${first}. We'll call you on +91 ${p.mobile} to confirm your demo on ${formatDate(p.preferredDate)} at ${formatTime(p.preferredTime)}.`;
      form.hidden = true;
      success.hidden = false;
      // restart the check animation
      const check = $('.demo-success__check', success);
      check.replaceWith(check.cloneNode(true));
      success.focus();
    };

    const reset = () => {
      form.reset();
      touched.clear();
      FIELD_ORDER.forEach((n) => setError(n, ''));
      hideSummary();
      if (count) count.textContent = '0 / 500';
      form.hidden = false;
      success.hidden = true;
    };

    $('[data-success-done]', success).addEventListener('click', () => { if (onDone) onDone(); else { reset(); form.elements.fullName.focus(); } });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return; // duplicate-submit guard
      hideSummary();
      const errors = validateAll();
      FIELD_ORDER.forEach((n) => touched.add(n));
      if (errors.length) {
        showSummary(`Please fix ${errors.length} ${errors.length === 1 ? 'field' : 'fields'} to book your demo:`, errors);
        return;
      }
      const payload = payloadFromForm();
      if (payload.website) { showSuccess(payload, false); return; } // spam trap: pretend success

      // remember only a short fingerprint + time of the last request (never the number itself)
      const RECENT_KEY = 'lf.demoLast';
      const fingerprint = Array.from(payload.mobile).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
      try {
        const [fp, at] = String(localStorage.getItem(RECENT_KEY) || '').split('|');
        if (fp === fingerprint && Date.now() - Number(at) < 10 * 60 * 1000) { showSuccess(payload, true); return; }
      } catch (_) { /* storage blocked: rely on server de-duplication */ }

      setBusy(true);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(CONFIG.demoEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
          credentials: 'same-origin',
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 400 && data && data.errors && typeof data.errors === 'object') {
          const serverErrors = Object.entries(data.errors)
            .filter(([name]) => RULES[name])
            .map(([name, message]) => { setError(name, String(message)); return { name, message: String(message) }; });
          if (serverErrors.length) {
            showSummary('Please check these details:', serverErrors);
            return;
          }
        }
        if (!res.ok) {
          // server answered (e.g. 429 rate limit, 5xx): show its message rather than a connection hint
          const failure = new Error(`Request failed (${res.status})`);
          failure.serverMessage = typeof data.message === 'string' && data.message.length < 200 ? data.message : '';
          throw failure;
        }
        try { localStorage.setItem(RECENT_KEY, `${fingerprint}|${Date.now()}`); } catch (_) { /* ignore */ }
        showSuccess(payload, Boolean(data.duplicate));
        toast('Demo request received. We will call you soon.');
      } catch (err) {
        const timeout = err && err.name === 'AbortError';
        showSummary(
          timeout ? 'The request took too long.' : "We couldn't send your request.",
          [],
          whatsappLink(payload)
        );
        const note = doc.createElement('li');
        note.textContent = (err && err.serverMessage) || 'Check your internet connection and try again, or send the same details on WhatsApp.';
        $('ul', summary).append(note);
        toast("We couldn't send your request. Please try again.", 'error');
      } finally {
        clearTimeout(timer);
        setBusy(false);
      }
    });

    return {
      form,
      setPlan(plan) { if (plan && PLAN_LABELS[plan]) form.elements.plan.value = plan; },
      reset,
      isDone: () => !success.hidden,
      focusFirst() { (form.hidden ? success : form.elements.fullName).focus({ preventScroll: true }); },
    };
  }

  function initDemo() {
    const modal = $('#demo-modal');
    const menu = $('#mobile-menu');
    wireDialog(modal, { closeOnBackdrop: true });
    const closeModal = () => closeDialog(modal);
    const modalForm = createDemoForm($('[data-demo-slot="modal"]', modal), { source: 'modal', onDone: closeModal });
    createDemoForm($('[data-demo-slot="inline"]'), { source: 'inline' });
    $('[data-modal-close]', modal)?.addEventListener('click', closeModal);
    modal?.addEventListener('close', () => { if (modalForm?.isDone()) modalForm.reset(); });

    const open = (trigger) => {
      if (!modal || !modalForm) { scrollToTarget('#book-demo'); return; }
      modalForm.setPlan(trigger?.dataset.plan);
      openDialog(modal, trigger);
      setTimeout(() => modalForm.focusFirst(), reduceMotion.matches ? 0 : 120);
    };
    doc.addEventListener('click', (e) => {
      const trigger = e.target.closest('[data-demo-open]');
      if (!trigger) return;
      e.preventDefault();
      if (menu?.open) closeDialog(menu, () => open(trigger));
      else open(trigger);
    });
  }

  /* ---------- 5. PRICING: GST switch ---------- */
  function initPricing() {
    const section = $('#pricing');
    const sw = $('[data-gst-switch]');
    if (!section || !sw) return;
    const live = $('[data-gst-live]');
    const apply = (inc) => {
      $$('[data-price-ex]', section).forEach((el) => { el.textContent = inc ? el.dataset.priceInc : el.dataset.priceEx; });
      $$('[data-gst-suffix]', section).forEach((el) => { el.textContent = inc ? 'incl. 18% GST' : '+ 18% GST'; });
      $$('[data-total-ex]', section).forEach((el) => { el.textContent = inc ? el.dataset.totalInc : el.dataset.totalEx; });
    };
    const toggle = () => {
      const inc = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', String(inc));
      section.dataset.gst = inc ? 'inc' : 'ex';
      if (live) live.textContent = inc ? 'Showing prices including 18% GST.' : 'Showing prices before GST. 18% GST is charged additionally.';
      if (reduceMotion.matches) { apply(inc); return; }
      section.classList.add('is-swapping');
      setTimeout(() => { apply(inc); section.classList.remove('is-swapping'); }, 160);
    };
    sw.addEventListener('click', toggle);
    $('#gst-label')?.addEventListener('click', toggle);
  }

  /* ---------- 6. FAQ ACCORDION ---------- */
  function initAccordion() {
    $$('[data-accordion] .acc__btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const panel = doc.getElementById(btn.getAttribute('aria-controls'));
        const open = btn.getAttribute('aria-expanded') !== 'true';
        btn.setAttribute('aria-expanded', String(open));
        if (panel) panel.hidden = !open;
        if (hasGSAP()) window.ScrollTrigger.refresh();
      });
    });
  }

  /* ---------- 7. TESTIMONIAL CAROUSEL ---------- */
  function initCarousel() {
    const box = $('[data-carousel]');
    if (!box) return;
    const viewport = $('.carousel__viewport', box);
    const track = $('.carousel__track', box);
    const slides = $$('.carousel__slide', box);
    const status = $('[data-carousel-status]', box);
    const toggleBtn = $('[data-carousel-toggle]', box);
    const toggleLabel = $('[data-carousel-toggle-label]', box);
    const twoUp = mq('(min-width: 768px)');
    let index = 0;
    let timer = null;
    let userPaused = reduceMotion.matches;
    let hover = false;
    let inView = false;

    const perView = () => (twoUp.matches ? 2 : 1);
    const positions = () => Math.max(1, slides.length - perView() + 1);
    const render = () => {
      index = ((index % positions()) + positions()) % positions();
      track.style.transform = `translate3d(${-index * (100 / perView())}%, 0, 0)`;
      slides.forEach((s, i) => {
        const visible = i >= index && i < index + perView();
        s.toggleAttribute('inert', !visible);
        s.setAttribute('aria-hidden', String(!visible));
      });
      const last = Math.min(slides.length, index + perView());
      status.textContent = perView() > 1 ? `Reviews ${index + 1}–${last} of ${slides.length}` : `Review ${index + 1} of ${slides.length}`;
    };
    const go = (i) => { index = i; render(); };
    const stop = () => { clearInterval(timer); timer = null; };
    const start = () => {
      stop();
      if (userPaused || hover || !inView || box.contains(doc.activeElement)) return;
      timer = setInterval(() => go(index + 1), 6500);
    };
    const syncToggle = () => {
      toggleBtn.setAttribute('aria-pressed', String(userPaused));
      $('use', toggleBtn).setAttribute('href', userPaused ? '#i-play' : '#i-pause');
      toggleLabel.textContent = userPaused ? 'Start automatic rotation' : 'Pause automatic rotation';
    };

    $('[data-carousel-prev]', box).addEventListener('click', () => { go(index - 1); stop(); });
    $('[data-carousel-next]', box).addEventListener('click', () => { go(index + 1); stop(); });
    toggleBtn.addEventListener('click', () => { userPaused = !userPaused; syncToggle(); userPaused ? stop() : start(); });
    box.addEventListener('mouseenter', () => { hover = true; stop(); });
    box.addEventListener('mouseleave', () => { hover = false; start(); });
    box.addEventListener('focusin', stop);
    box.addEventListener('focusout', () => setTimeout(start, 0));
    box.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { go(index + 1); stop(); }
      if (e.key === 'ArrowLeft') { go(index - 1); stop(); }
    });
    // swipe (buttons remain the primary, accessible control)
    let x0 = null;
    viewport.addEventListener('pointerdown', (e) => { x0 = e.clientX; });
    viewport.addEventListener('pointerup', (e) => {
      if (x0 === null) return;
      const dx = e.clientX - x0;
      x0 = null;
      if (Math.abs(dx) > 40) { go(index + (dx < 0 ? 1 : -1)); stop(); }
    });
    new IntersectionObserver(([en]) => { inView = en.isIntersecting; inView ? start() : stop(); }).observe(box);
    twoUp.addEventListener('change', render);
    reduceMotion.addEventListener('change', (e) => { if (e.matches) { userPaused = true; syncToggle(); stop(); } });
    syncToggle();
    render();
  }

  /* ---------- 8. PRODUCT SHOWCASE (tabs; pinned scroll on desktop) ---------- */
  function initShowcase() {
    const section = $('#product');
    const pinEl = $('[data-showcase]');
    const tablist = $('.showcase__tabs');
    const tabs = $$('.stab');
    if (!section || !tabs.length) return;
    const panels = tabs.map((t) => doc.getElementById(t.getAttribute('aria-controls')));
    let active = 0;
    let st = null;

    const activate = (i) => {
      if (i === active) return;
      active = i;
      tabs.forEach((t, k) => {
        const on = k === i;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        panels[k].classList.toggle('is-active', on);
        panels[k].toggleAttribute('inert', !on);
        if (on) panels[k].removeAttribute('aria-hidden'); else panels[k].setAttribute('aria-hidden', 'true');
      });
      if (!st && tablist.scrollWidth > tablist.clientWidth) {
        const t = tabs[i];
        tablist.scrollTo({ left: t.offsetLeft - tablist.offsetLeft - 16, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
      }
    };
    const select = (i, focus) => {
      i = (i + tabs.length) % tabs.length;
      if (st) {
        scrollToY(st.start + (st.end - st.start) * ((i + 0.5) / tabs.length));
      } else {
        activate(i);
        tabs.forEach((t, k) => t.style.setProperty('--p', k === i ? 1 : 0));
      }
      if (focus) tabs[i].focus({ preventScroll: true });
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(i, false));
      t.addEventListener('keydown', (e) => {
        const keys = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
        if (keys[e.key]) { e.preventDefault(); select(active + keys[e.key], true); }
        if (e.key === 'Home') { e.preventDefault(); select(0, true); }
        if (e.key === 'End') { e.preventDefault(); select(tabs.length - 1, true); }
      });
    });
    tabs[0].style.setProperty('--p', 1);
    const syncOrientation = () => tablist.setAttribute('aria-orientation', desktop.matches ? 'vertical' : 'horizontal');
    desktop.addEventListener('change', syncOrientation);
    syncOrientation();

    if (!hasGSAP() || !pinEl) return;
    window.gsap.matchMedia().add('(min-width: 1024px) and (min-height: 680px) and (prefers-reduced-motion: no-preference)', () => {
      section.classList.add('is-pinned-mode');
      st = window.ScrollTrigger.create({
        trigger: pinEl,
        start: 'top top',
        end: () => `+=${Math.round(window.innerHeight * 0.85 * tabs.length)}`,
        pin: true,
        anticipatePin: 1,
        invalidateOnRefresh: true,
        onUpdate: (self) => {
          const p = self.progress * tabs.length;
          const i = Math.min(tabs.length - 1, Math.floor(p));
          activate(i);
          tabs.forEach((t, k) => t.style.setProperty('--p', k < i ? 1 : k === i ? Math.min(1, p - i) : 0));
        },
      });
      return () => {
        section.classList.remove('is-pinned-mode');
        st = null;
        tabs.forEach((t, k) => t.style.setProperty('--p', k === active ? 1 : 0));
      };
    });
  }

  /* ---------- 9. SCROLL MOTION (GSAP) ---------- */
  function splitWords(el) {
    const text = el.textContent.replace(/\s+/g, ' ').trim();
    const frag = doc.createDocumentFragment();
    const walk = (node, gradient) => {
      node.childNodes.forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) {
          child.textContent.split(/(\s+)/).forEach((part) => {
            if (!part) return;
            if (/^\s+$/.test(part)) { frag.append(doc.createTextNode(' ')); return; }
            const line = doc.createElement('span');
            line.className = 'split-line';
            const word = doc.createElement('span');
            word.className = gradient ? 'split-word text-grad' : 'split-word';
            word.textContent = part;
            line.append(word);
            frag.append(line);
          });
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          walk(child, gradient || child.classList.contains('text-grad'));
        }
      });
    };
    walk(el, false);
    el.replaceChildren(frag);
    el.setAttribute('aria-label', text);
    return $$('.split-word', el);
  }

  function initMotion() {
    if (!hasGSAP() || reduceMotion.matches) { root.classList.add('motion-off'); return; }
    const { gsap, ScrollTrigger } = window;
    gsap.registerPlugin(ScrollTrigger);
    root.classList.add('motion-on');

    // headings: staggered word reveal
    $$('[data-split]').forEach((h) => {
      const words = splitWords(h);
      gsap.set(words, { yPercent: 115, rotate: 4, opacity: 0 });
      ScrollTrigger.create({
        trigger: h, start: 'top 88%', once: true,
        onEnter: () => gsap.to(words, { yPercent: 0, rotate: 0, opacity: 1, duration: 0.95, ease: 'power4.out', stagger: 0.045 }),
      });
    });

    // generic fade/slide reveals
    gsap.set('[data-reveal]', { opacity: 0, y: 26 });
    ScrollTrigger.batch('[data-reveal]', {
      start: 'top 90%', once: true,
      onEnter: (els) => gsap.to(els, { opacity: 1, y: 0, duration: 0.8, ease: 'power3.out', stagger: 0.08, clearProps: 'transform' }),
    });

    // grid cards: scale + rise stagger (transitions are suspended while GSAP owns the transform)
    const cards = $$('[data-bento]');
    cards.forEach((c) => c.classList.add('is-entering'));
    gsap.set(cards, { opacity: 0, y: 22, scale: 0.96 });
    ScrollTrigger.batch(cards, {
      start: 'top 92%', once: true,
      onEnter: (els) => gsap.to(els, {
        opacity: 1, y: 0, scale: 1, duration: 0.75, ease: 'back.out(1.4)', stagger: 0.07,
        onComplete: () => els.forEach((el) => { gsap.set(el, { clearProps: 'transform' }); el.classList.remove('is-entering'); }),
      }),
    });

    // mini charts grow from the baseline
    $$('.mini-chart, .bars').forEach((chart) => {
      gsap.from($$('i', chart), {
        scaleY: 0, duration: 0.9, ease: 'power3.out', stagger: 0.05,
        scrollTrigger: { trigger: chart, start: 'top 92%', once: true },
      });
    });

    // stats count-up
    $$('[data-count]').forEach((el) => {
      const target = Number(el.dataset.count);
      const obj = { v: 0 };
      el.textContent = '0';
      ScrollTrigger.create({
        trigger: el, start: 'top 90%', once: true,
        onEnter: () => gsap.to(obj, { v: target, duration: 1.6, ease: 'power2.out', onUpdate: () => { el.textContent = String(Math.round(obj.v)); } }),
      });
    });

    // how-it-works: line draws with scroll, steps pop in as it passes
    const steps = $('[data-steps]');
    if (steps) {
      const fill = $('.steps__fill', steps);
      gsap.matchMedia().add({ wide: '(min-width: 900px)', narrow: '(max-width: 899.98px)' }, (ctx) => {
        const prop = ctx.conditions.wide ? 'scaleX' : 'scaleY';
        gsap.fromTo(fill, { [prop]: 0 }, { [prop]: 1, ease: 'none', scrollTrigger: { trigger: steps, start: 'top 75%', end: 'bottom 65%', scrub: 0.6 } });
      });
      $$('[data-step]', steps).forEach((step) => {
        gsap.from(step, { opacity: 0, y: 30, duration: 0.7, ease: 'power3.out', scrollTrigger: { trigger: step, start: 'top 85%', once: true } });
        gsap.from($('.step__num', step), { scale: 0.6, duration: 0.7, ease: 'back.out(2)', scrollTrigger: { trigger: step, start: 'top 85%', once: true } });
      });
    }

    // plan cards: subtle lift on enter
    gsap.from('.unlock__plus', { scale: 0, rotate: -90, duration: 0.8, ease: 'back.out(2)', scrollTrigger: { trigger: '.unlock', start: 'top 75%', once: true } });

    // recalc after fonts/images settle (pin lengths, trigger positions)
    if (doc.fonts?.ready) doc.fonts.ready.then(() => ScrollTrigger.refresh());
    window.addEventListener('load', () => ScrollTrigger.refresh(), { once: true });
  }

  /* ---------- 10. POINTER EFFECTS: hero parallax, tilt, magnetic ---------- */
  function initHeroParallax() {
    if (reduceMotion.matches) return;
    const hero = $('.hero');
    if (!hero) return;
    const layers = $$('[data-depth]', hero).map((el) => ({ el, depth: Number(el.dataset.depth) || 0 }));
    const tilt = $('[data-tilt-layer]', hero);
    const target = { x: 0, y: 0 };
    const cur = { x: 0, y: 0, s: 0 };
    let raf = 0;
    let visible = true;

    const frame = () => {
      raf = 0;
      const heroH = hero.offsetHeight || 1;
      const scrollP = clamp(window.scrollY / heroH, 0, 1);
      cur.x += (target.x - cur.x) * 0.08;
      cur.y += (target.y - cur.y) * 0.08;
      cur.s += (scrollP - cur.s) * 0.2;
      layers.forEach(({ el, depth }) => {
        const tx = cur.x * depth * 26;
        const ty = cur.y * depth * 18 - cur.s * depth * 90;
        el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
      });
      if (tilt) {
        tilt.style.setProperty('--ry', `${(cur.x * 6).toFixed(2)}deg`);
        tilt.style.setProperty('--rx', `${(-cur.y * 5 + cur.s * 6).toFixed(2)}deg`);
      }
      const settled = Math.abs(target.x - cur.x) < 0.001 && Math.abs(target.y - cur.y) < 0.001 && Math.abs(scrollP - cur.s) < 0.001;
      if (!settled && visible) raf = requestAnimationFrame(frame);
    };
    const kick = () => { if (!raf && visible) raf = requestAnimationFrame(frame); };

    if (finePointer.matches) {
      hero.addEventListener('pointermove', (e) => {
        const r = hero.getBoundingClientRect();
        target.x = ((e.clientX - r.left) / r.width - 0.5) * 2;
        target.y = ((e.clientY - r.top) / r.height - 0.5) * 2;
        kick();
      });
      hero.addEventListener('pointerleave', () => { target.x = 0; target.y = 0; kick(); });
    }
    window.addEventListener('scroll', kick, { passive: true });
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) kick(); }).observe(hero);
    kick();
  }

  function initTilt() {
    if (!finePointer.matches || reduceMotion.matches) return;
    $$('.tilt').forEach((el) => {
      let raf = 0;
      el.addEventListener('pointerenter', () => el.classList.add('is-hovered'));
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width;
        const y = (e.clientY - r.top) / r.height;
        const strength = Math.min(1, 420 / r.width);
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
          el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
          if (!el.classList.contains('is-entering')) {
            el.style.transform = `perspective(1000px) rotateX(${((0.5 - y) * 7 * strength).toFixed(2)}deg) rotateY(${((x - 0.5) * 8 * strength).toFixed(2)}deg)`;
          }
        });
      });
      el.addEventListener('pointerleave', () => {
        cancelAnimationFrame(raf);
        el.classList.remove('is-hovered');
        el.style.transform = '';
      });
    });
  }

  function initMagnetic() {
    if (!finePointer.matches || reduceMotion.matches) return;
    $$('[data-magnetic]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        el.style.translate = `${clamp(dx * 0.22, -8, 8).toFixed(1)}px ${clamp(dy * 0.3, -6, 6).toFixed(1)}px`;
      });
      el.addEventListener('pointerleave', () => { el.style.translate = ''; });
    });
  }

  /* ---------- 11. HERO 3D (lazy, desktop-only, static fallback) ---------- */
  function initHeroGL() {
    const canvas = $('#hero-gl');
    if (!canvas) return;
    const conn = navigator.connection;
    const capable = !reduceMotion.matches && desktop.matches && finePointer.matches
      && !(conn && conn.saveData)
      && (navigator.hardwareConcurrency || 4) >= 4
      && (!navigator.deviceMemory || navigator.deviceMemory >= 4);
    if (!capable) return;
    const start = () => {
      import('/assets/js/hero-3d.js')
        .then((m) => m.mountHeroHelix(canvas, { hero: $('.hero') }))
        .catch(() => { /* decorative only: CSS gradient background stays */ });
    };
    const schedule = () => ('requestIdleCallback' in window ? window.requestIdleCallback(start, { timeout: 3000 }) : setTimeout(start, 1500));
    if (doc.readyState === 'complete') schedule(); else window.addEventListener('load', schedule, { once: true });
  }

  /* ---------- BOOT ---------- */
  function boot() {
    $$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
    initLenis();
    initAnchors();
    initScrollUI();
    initMenu();
    initDemo();
    initPricing();
    initAccordion();
    initCarousel();
    initShowcase();
    initMotion();
    initHeroParallax();
    initTilt();
    initMagnetic();
    initHeroGL();
    // deep link from other pages (e.g. /#book-demo) once layout is final
    if (location.hash.length > 1 && doc.getElementById(location.hash.slice(1))) {
      window.addEventListener('load', () => scrollToTarget(location.hash, { focus: false }), { once: true });
    }
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
