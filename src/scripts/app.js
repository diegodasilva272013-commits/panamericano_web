import { SUPABASE } from "./config.js";
import Lenis from "lenis";
import { cityCopy } from "./place-label.js";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { CONTENT, setContent, ORIGINS, destinationsFor, short, DESTINATIONS, BOLETERIAS, FAQ, SERVICES, GALLERY, BOARD_IMAGE, esc } from "./data.js";
import { initSchedule, setRoute, fillSelect, refreshScheduleView } from "./schedule.js";
import { initBooking, prefill, refreshBookingSchedule } from "./booking.js";
import { initVoice } from "./voice.js";
import { initWhatsapp } from "./whatsapp.js";
import { initJourney } from "./journey.js";

gsap.registerPlugin(ScrollTrigger);
const $ = (s) => document.querySelector(s);
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
let lenis;

/* ---------- Efecto sticky grid (hero) ---------- */
class StickyGridScroll {
  constructor() {
    this.getElements();
    this.initContent();
    this.groupItemsByColumn();
    this.addParallaxOnScroll();
    this.animateTitleOnScroll();
    this.animateGridOnScroll();
  }
  getElements() {
    this.block = document.querySelector(".block--main");
    if (!this.block) return;
    this.wrapper = this.block.querySelector(".block__wrapper");
    this.content = this.block.querySelector(".content");
    this.title = this.block.querySelector(".content__title");
    this.description = this.block.querySelector(".content__description");
    this.button = this.block.querySelector(".content__button");
    this.grid = this.block.querySelector(".gallery__grid");
    this.items = this.block.querySelectorAll(".gallery__item");
  }
  initContent() {
    if (this.description && this.button) gsap.set([this.description, this.button], { opacity: 0, pointerEvents: "none" });
    if (this.content && this.title) {
      const dy = (this.content.offsetHeight - this.title.offsetHeight) / 2;
      this.titleOffsetY = (dy / this.content.offsetHeight) * 100;
      gsap.set(this.title, { yPercent: this.titleOffsetY });
    }
  }
  groupItemsByColumn() {
    this.numColumns = 3;
    this.columns = Array.from({ length: this.numColumns }, () => []);
    this.items.forEach((item, i) => this.columns[i % this.numColumns].push(item));
  }
  addParallaxOnScroll() {
    if (!this.block || !this.wrapper) return;
    gsap.from(this.wrapper, { yPercent: -100, ease: "none", scrollTrigger: { trigger: this.block, start: "top bottom", end: "top top", scrub: true } });
  }
  animateTitleOnScroll() {
    if (!this.block || !this.title) return;
    gsap.from(this.title, { opacity: 0, duration: 0.7, ease: "power1.out", scrollTrigger: { trigger: this.block, start: "top 57%", toggleActions: "play none none reset", onRefresh: (self) => { if (self.scroll() > self.start) gsap.set(this.title, { opacity: 1 }); } } });
  }
  gridRevealTimeline(columns = this.columns) {
    const tl = gsap.timeline();
    const wh = $("#site-viewport").clientHeight;
    const dy = wh - (wh - this.grid.offsetHeight) / 2;
    columns.forEach((col, i) => {
      const fromTop = i % 2 === 0;
      tl.from(col, { y: dy * (fromTop ? -1 : 1), stagger: { each: 0.06, from: fromTop ? "end" : "start" }, ease: "power1.inOut" }, "grid-reveal");
    });
    return tl;
  }
  gridZoomTimeline(columns = this.columns) {
    const tl = gsap.timeline({ defaults: { duration: 1, ease: "power3.inOut" } });
    tl.to(this.grid, { scale: 2.05 });
    tl.to(columns[0], { xPercent: -40 }, "<");
    tl.to(columns[2], { xPercent: 40 }, "<");
    tl.to(columns[1], { yPercent: (i) => (i < Math.floor(columns[1].length / 2) ? -1 : 1) * 40, duration: 0.5, ease: "power1.inOut" }, "-=.5");
    return tl;
  }
  toggleContent(isVisible = true) {
    if (!this.title || !this.description || !this.button) return;
    gsap.timeline({ defaults: { overwrite: true } })
      .to(this.title, { yPercent: isVisible ? 0 : this.titleOffsetY, duration: 0.7, ease: "power2.inOut" })
      .to([this.description, this.button], { opacity: isVisible ? 1 : 0, duration: 0.4, ease: `power1.${isVisible ? "inOut" : "out"}`, pointerEvents: isVisible ? "all" : "none" }, isVisible ? "-=90%" : "<");
  }
  destroy() {
    ScrollTrigger.getAll().forEach((st) => { if (st.trigger === this.block) { st.animation?.revert?.(); st.kill(); } });
    gsap.set([this.wrapper, this.title, this.description, this.button, this.grid, ...this.items], { clearProps: "all" });
  }
  animateGridOnScroll() {
    const tl = gsap.timeline({ scrollTrigger: { trigger: this.block, start: "top 25%", end: "bottom bottom", scrub: true } });
    tl.add(this.gridRevealTimeline()).add(this.gridZoomTimeline(), "-=.6").add(() => this.toggleContent(tl.scrollTrigger.direction === 1), "-=.32");
  }
}

function initSmoothScrolling() {
  lenis = new Lenis({ wrapper: $("#site-viewport"), content: $("#site-scroll-content"), lerp: 0.08, wheelMultiplier: 1.2 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || a.getAttribute("href") === "#") return;
    const target = document.querySelector(a.getAttribute("href"));
    if (!target) return;
    e.preventDefault();
    lenis.scrollTo(target, { offset: -($("#nav").offsetHeight + 12), duration: 1.4 });
  });
}
const goTo = (sel) => lenis ? lenis.scrollTo(sel, { offset: -($("#nav").offsetHeight + 12), duration: 1.4 }) : document.querySelector(sel)?.scrollIntoView({ behavior: "smooth" });

/* ---------- Contenido dinámico ---------- */

function renderDestinationRail(){
  $("#rail").innerHTML = DESTINATIONS.map((d) => `
    <article class="card">
      <img src="${esc(d.image || `/img/${d.img}.avif`)}" alt="${esc(short(d.name))}" draggable="false" loading="lazy" decoding="async" />
      <div class="card__body">
        <span class="card__tag">${esc(d.tag)}</span>
        <h3>${esc(short(d.name))}</h3>
        <p>${esc(cityCopy(d.text))}</p>
        <button type="button" data-goto="${esc(d.name)}">Ver horarios</button>
      </div>
    </article>`).join("");
}

function renderStatic() {
  $("#gallery").innerHTML = GALLERY.map((g) =>
    `<li class="gallery__item"><img class="gallery__image" fetchpriority="low" decoding="async" data-src="${esc(g.src)}" alt="${esc(short(g.caption))}" style="${g.zoom ? "object-position:100% 50%;transform:scale(1.5)" : ""}" /><span class="gallery__cap">${esc(short(g.caption))}</span></li>`).join("");

  renderDestinationRail();

  const board = document.querySelector(".board__media img");
  if (board && BOARD_IMAGE?.src) { if (board.getAttribute("src") !== BOARD_IMAGE.src) board.src = BOARD_IMAGE.src; board.alt = BOARD_IMAGE.alt || ""; }

  $("#specs").innerHTML = SERVICES.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
  $("#faq").innerHTML = FAQ.map(([q, ans]) => `<details><summary>${esc(q)}</summary><div class="ans"><p>${esc(ans)}</p></div></details>`).join("");
  $("#boleterias").innerHTML = BOLETERIAS.map((b) =>
    `<li><div><b>${esc(short(b.name))}</b>${b.sub ? `<small>${esc(b.sub)}</small>` : ""}</div><a href="tel:+54${b.tel.replace(/\D/g, "")}">${esc(b.tel)}</a></li>`).join("");
}

/* ---------- Buscador de portada ---------- */
function initFinder() {
  const o = $("#f-origin"), d = $("#f-dest");
  fillSelect(o, ORIGINS, "San Salvador de Jujuy");
  fillSelect(d, destinationsFor(o.value), "La Quiaca");
  o.addEventListener("change", () => fillSelect(d, destinationsFor(o.value), d.value));
  $("#f-swap").addEventListener("click", () => {
    const no = d.value, nd = o.value;
    if (!ORIGINS.includes(no)) return gsap.fromTo("#f-swap", { x: -4 }, { x: 0, duration: 0.5, ease: "elastic.out(1,.3)" });
    o.value = no; fillSelect(d, destinationsFor(no), nd);
  });
  $("#finder").addEventListener("submit", (e) => { e.preventDefault(); setRoute(o.value, d.value); goTo("#horarios"); });
}

/* ---------- Animaciones ---------- */
function initMotion() {
  ScrollTrigger.create({ start: 40, end: "max", onUpdate: (s) => $("#nav").classList.toggle("is-solid", s.scroll() > 40) });

  if (!reduce) {

    document.querySelectorAll(".sec__head,.sched,.book,.faq,.specs div,.facts__item,.contact__lead,.boleterias li,.board__media,.board,.sched").forEach((el) => el.classList.add("rv"));
    ScrollTrigger.batch(".rv", { start: "top 88%", once: true, onEnter: (els) => gsap.to(els, { opacity: 1, y: 0, duration: 1, ease: "power3.out", stagger: 0.08 }) });

    document.querySelectorAll("[data-count]").forEach((el) => {
      const end = +el.dataset.count, o = { v: 0 };
      ScrollTrigger.create({ trigger: el, start: "top 90%", once: true, onEnter: () => gsap.to(o, { v: end, duration: 1.6, ease: "power2.out", onUpdate: () => (el.textContent = Math.round(o.v)) }) });
    });

  } else {
    document.querySelectorAll("[data-count]").forEach((el) => (el.textContent = el.dataset.count));
  }
}

function initNavPalette() {
  // nav clara sobre las secciones crema
  ScrollTrigger.create({ trigger: ".swoosh", start: "top 64px", end: "max", onUpdate: (st) => $("#nav").classList.toggle("is-light", st.progress > 0) });
}

function initRail() {
  const rail = $("#rail");
  let down = false, sx = 0, sl = 0, moved = false;
  rail.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") return; down = true; moved = false; sx = e.clientX; sl = rail.scrollLeft; });
  window.addEventListener("pointermove", (e) => { if (!down) return; const dx = e.clientX - sx; if (Math.abs(dx) > 4) { moved = true; rail.classList.add("is-drag"); } rail.scrollLeft = sl - dx; });
  window.addEventListener("pointerup", () => { down = false; rail.classList.remove("is-drag"); });
  rail.addEventListener("click", (e) => {
    const b = e.target.closest("[data-goto]");
    if (!b || moved) return;
    const dest = b.dataset.goto;
    const J = "San Salvador de Jujuy";
    if (dest === J) setRoute("La Quiaca", J);
    else if (destinationsFor(J).includes(dest)) setRoute(J, dest);
    else setRoute("Tilcara", dest);
    goTo("#horarios");
  });
}

// La edición en ERP y /admin publica en el mismo documento. Actualizar solo
// recorridos y destinos con la página abierta, sin tocar el hero ni un pago.
function watchPublishedSchedule(){
 if(!SUPABASE.url||!SUPABASE.anonKey)return;
 let prev=structuredClone({routes:CONTENT.routes,destinations:CONTENT.destinations}),pending=false,stamp=null;
 async function refresh(){
  if(document.hidden||pending)return;pending=true;
  try{
   const resp=await fetch(`${SUPABASE.url}/rest/v1/site_content?id=eq.main&select=data,updated_at`,{headers:{apikey:SUPABASE.anonKey,Authorization:`Bearer ${SUPABASE.anonKey}`},cache:"no-store"});
   if(!resp.ok)return;const row=(await resp.json())?.[0];if(!row?.data||row.updated_at===stamp)return;
   const next=structuredClone({routes:row.data.routes||[],destinations:row.data.destinations||[]});
   if(!next.routes.length||!Array.isArray(next.destinations))return;
   if(JSON.stringify(next)===JSON.stringify(prev)){stamp=row.updated_at;return;}
   const old=new Map(prev.routes.map(r=>[r.id,JSON.stringify(r)])),changed=new Set(next.routes.filter(r=>old.get(r.id)!==JSON.stringify(r)).map(r=>r.id));
   for(const r of prev.routes)if(!next.routes.some(x=>x.id===r.id))changed.add(r.id);
   setContent({...CONTENT,...next});prev=next;stamp=row.updated_at;
   const o=$("#f-origin"),d=$("#f-dest");if(o&&d){const ov=o.value,dv=d.value;fillSelect(o,ORIGINS,ov);fillSelect(d,destinationsFor(o.value),dv);}
   refreshScheduleView();refreshBookingSchedule(changed);renderDestinationRail();
  }catch{/* El servidor sigue siendo la autoridad para reservar. */}finally{pending=false;}
 }
 refresh();setInterval(refresh,30000);document.addEventListener("visibilitychange",refresh);
}

/* ---------- Arranque del resto de la pagina (se descarga despues de mostrar la portada) ---------- */
const later = (fn) => requestAnimationFrame(() => setTimeout(fn, 0));

export function startApp() {
  // tanda 1: contenido y widgets
  later(() => {
    renderStatic();
    document.querySelectorAll("img[data-src]").forEach((im) => { im.src = im.dataset.src; im.removeAttribute("data-src"); });
    initFinder();
    initSchedule({ onBook: (p) => { prefill(p); goTo("#reservar"); } });
    initBooking();
    initVoice();
    initWhatsapp();
    initRail();
    watchPublishedSchedule();

    // tanda 2: scroll suave, efectos y animaciones
    later(() => {
      initSmoothScrolling();
      let grid = new StickyGridScroll();
      let rz = 0, lastW = innerWidth, lastH = innerHeight;
      addEventListener("resize", () => {
        clearTimeout(rz);
        rz = setTimeout(() => {
          if (Math.abs(innerWidth - lastW) < 2 && Math.abs(innerHeight - lastH) < 60) return; // la barra del navegador en celular no cuenta
          lastW = innerWidth; lastH = innerHeight;
          grid.destroy(); grid = new StickyGridScroll(); ScrollTrigger.refresh();
        }, 250);
      });
      initMotion();
      initNavPalette();
      initJourney(reduce);
      ScrollTrigger.refresh();
    });
  });
}

