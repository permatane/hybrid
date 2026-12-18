"""Generate the pinned Canvas module from the standalone Gateway source."""
import json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
public=root/'public/rivis-cloud'
js=(public/'gateway.js').read_text()
html=(public/'index.html').read_text().split('<body>',1)[1].split('</body>',1)[0]
html=html.replace('<a id="loginBtn" class="button primary" href="/api/auth-start" hidden>Login</a>','<button id="loginBtn" type="button" class="button primary" hidden>Login</button>')
css=(public/'gateway.css').read_text().replace(':root',':host').replace('body{',':host{').replace('min-height:100vh','min-height:0').replace('clamp(28px,7vh,74px)','16px')
css+='\n:host{display:block;overflow:auto;flex:1;min-height:0;width:100%}main{max-width:100%;padding:16px}header{margin-bottom:16px}'
# The inline module is fetched and SHA-256 verified before it can execute.
module=js+'\nwindow.RIVIS_MOUNT_CANVAS_GATEWAY=function(host,options){\n const root=host.attachShadow({mode:"open"});\n const style=document.createElement("style");style.textContent='+json.dumps(css)+';\n const template=document.createElement("template");template.innerHTML='+json.dumps(html)+';\n root.append(style,template.content.cloneNode(true));\n root.getElementById("loginBtn").removeAttribute("href");\n return window.RIVIS_CREATE_GATEWAY({...options,root,direct:true});\n};\n'
(root/'hybrid/rivis.gateway.js').write_text(module)
