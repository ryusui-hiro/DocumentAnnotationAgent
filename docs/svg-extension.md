# SVG picker extension

Takes one SVG you choose on a web page and sends it to your [asset studio](asset-studio.md). It is for Chromium browsers and is not published in a store.

## Install

1. Run `npm run build:extension`.
2. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select `dist-extension`.

## Use

1. Click the extension's icon, then click an SVG on the page. With the keyboard, ← and → step through them, Enter takes one and Esc cancels.
2. A review page shows the picture, where it came from and what is missing.
3. Enter the address of your asset studio once, for example `http://127.0.0.1:5173/`, and choose **Send to asset studio**. **Save SVG** writes a file instead.

It is a copy of that moment and does not follow later changes to the page. The review is kept in memory only, so reloading it loses the picture. Check that you may use the picture before you publish it.

## What is taken

- The chosen SVG with the values its styles resolve to, and the gradients, clips, masks and symbols it uses, even when they are elsewhere on the page.
- The page address without its `?` and `#` parts, the time, the size, the `viewBox`, the original units, and whether the original structure is complete.
- Images the page itself may read.

Hidden parts, comments, `data-` attributes, links, scripts and event handlers are left out. Nothing else on the page, in frames or in other tabs is read. What follows `?` in the address can hold private words, so it is not recorded.

## What is listed as missing

| Item | What happens |
| --- | --- |
| Image blocked by its site, too large, or itself an SVG | A dashed box keeps its place |
| Web font | Named, not copied; another font is shown |
| HTML inside the SVG | A dashed box |
| Reference to another file, or CSS that SVG cannot hold | Left out |

The extension does not get around a site's limits on reading its files.

## What cannot be taken

Canvas pictures, image files, other pages in frames, the PDF viewer and browser pages. The extension says so; save the file and open it in the studio.

## Safety

- Permissions are `activeTab` and `scripting`: it can reach a tab only after you click the icon there.
- The picture goes only to the window the extension opened, and only while that window shows the address you typed. That address must be HTTPS, or HTTP on this computer. A studio served with `Cross-Origin-Opener-Policy` cannot answer; use **Save SVG**.
- The studio accepts a picture only from an extension window that opened it, checks its shape and size, and removes scripts, handlers and outside references again.
- Limits: 20,000 elements, 20 million characters, 50 fetched images, 5 MB an image and 12 MB in all.

## Test

`npm run build:extension && npm run build:pages && npm run test:extension` uses its own page on local servers. The part that loads the extension needs a full Chromium such as Chrome for Testing (`ASTRA_CHROMIUM` sets its path); without one that part is skipped and says so.
