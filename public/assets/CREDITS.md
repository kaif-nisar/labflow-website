# Asset credits

Assets used by the landing page (`/index.html`) and the legal pages (`/terms.html`, `/privacy.html`).
All files are stored locally in `/public/assets/`; nothing is hotlinked.

## Photographs

All three photos are from Pexels, under the [Pexels License](https://www.pexels.com/license/): free for commercial use, attribution not required but given here.
Backgrounds were removed with the MODNet matting model (see below), then cropped, resized and saved as WebP with transparency.

| File | Original | Photographer |
|---|---|---|
| `images/doctor-scrubs-420.webp`, `images/doctor-scrubs-720.webp` | [Smiling Doctor Standing on White Background](https://www.pexels.com/photo/smiling-doctor-standing-on-white-background-19963127/) | Tessy Agbonome |
| `images/doctor-coat-420.webp`, `images/doctor-coat-720.webp` | [Smiling Male Doctor in White Coat Portrait](https://www.pexels.com/photo/smiling-male-doctor-in-white-coat-portrait-38618417/), cropped above the belt | Hiếu Lê |
| `images/doctor-senior-420.webp`, `images/doctor-senior-720.webp` | [Confident Female Doctor Smiling in White Coat](https://www.pexels.com/photo/confident-female-doctor-smiling-in-white-coat-38618420/) | Hiếu Lê |

`images/og-labflow.jpg` (social share image) is a screenshot of this landing page's own hero, so it contains the photos above.

Product screens on the page are HTML/CSS mock-ups filled with sample data, not screenshots of real customer data.

## Icons

[Lucide](https://lucide.dev) icons (lucide-static 0.460.0), inlined as an SVG sprite. ISC License, © Lucide Contributors.

## Fonts

Self-hosted variable fonts from [Fontsource](https://fontsource.org) (`@fontsource-variable` 5.1.1), SIL Open Font License 1.1:

- Plus Jakarta Sans: `fonts/plus-jakarta-sans-*.woff2`
- Inter: `fonts/inter-*.woff2`

The `*-rupee-wght.woff2` files are subsets of the Fontsource latin-ext files that contain only the ₹ sign (U+20B9), made with subset-font (HarfBuzz). They keep the weight axis and the same licence.

## Scripts (loaded from jsDelivr, pinned with integrity hashes)

- [GSAP 3.12.5 and ScrollTrigger](https://gsap.com): GreenSock standard "no charge" licence
- [Lenis 1.1.18](https://github.com/darkroomengineering/lenis): MIT

## Tools used during production (not shipped)

- MODNet portrait matting model ([Xenova/modnet](https://huggingface.co/Xenova/modnet)), Apache-2.0, run through Transformers.js to cut out the photos.
