// Orb Console — servidor estático mínimo (serve o index.html e o favicon).
// Deploy no Railway direto do repo: qualquer git push atualiza o orb.uwy.app.
const http = require("http");
const fs = require("fs");
const path = require("path");

const HTML = fs.readFileSync(path.join(__dirname, "index.html"));
let FAVICON = "";
try { FAVICON = fs.readFileSync(path.join(__dirname, "favicon.svg"), "utf8"); } catch (e) {}

const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
  if (req.url && req.url.indexOf("/favicon") === 0) {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    res.end(FAVICON);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(HTML);
}).listen(PORT, () => console.log("Orb console on :" + PORT));
