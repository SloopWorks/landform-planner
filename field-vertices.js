"use strict";

window.LandformFieldVertices = (() => {
  const ns="http://www.w3.org/2000/svg";
  function local(map,x,y) {
    const matrix=map.getScreenCTM();
    if(!matrix)return null;
    const p=new DOMPoint(x,y).matrixTransform(matrix.inverse());
    return [p.x,p.y];
  }

  // Screen-sized handles sit above the atlas geometry without changing the source vertices.
  function attach(map,{getPoints,onMove,label}) {
    const group=document.createElementNS(ns,"g");
    group.dataset.vertexEditor=label;
    let dragging=null,ignoreClickUntil=0;
    function render() {
      const points=getPoints()||[];
      if(!points.length){group.replaceChildren();group.remove();return;}
      if(group.parentNode!==map)map.append(group);
      const matrix=map.getScreenCTM(),sx=Math.max(.001,Math.hypot(matrix?.a||0,matrix?.b||0)),sy=Math.max(.001,Math.hypot(matrix?.c||0,matrix?.d||0));
      while(group.childElementCount>points.length)group.lastChild.remove();
      points.forEach(([x,y],i)=>{
        let handle=group.children[i];
        if(!handle){
          handle=document.createElementNS(ns,"g");
          handle.setAttribute("tabindex","0");handle.setAttribute("role","button");
          handle.setAttribute("aria-label","Move "+label+" "+(i+1));
          handle.setAttribute("aria-keyshortcuts","ArrowLeft ArrowRight ArrowUp ArrowDown");
          handle.dataset.vertexIndex=i;handle.style.cursor="grab";
          const target=document.createElementNS(ns,"circle");
          target.setAttribute("r","14");target.setAttribute("fill","transparent");
          const dot=document.createElementNS(ns,"circle");
          dot.setAttribute("r","5.5");dot.setAttribute("fill","#e9fff3");dot.setAttribute("stroke","#175b42");dot.setAttribute("stroke-width","2");
          const title=document.createElementNS(ns,"title");title.textContent="Drag or use the arrow keys to move "+label+" "+(i+1);
          handle.append(title,target,dot);group.append(handle);
        }
        handle.setAttribute("transform","translate("+x+" "+y+") scale("+(1/sx)+" "+(1/sy)+")");
      });
    }
    function selected(e){const h=e.target.closest?.("[data-vertex-index]");return h?.parentNode===group?h:null;}
    map.addEventListener("pointerdown",e=>{
      const h=selected(e);if(!h||e.button!==0)return;
      e.preventDefault();e.stopImmediatePropagation();h.focus({preventScroll:true});
      dragging={index:Number(h.dataset.vertexIndex),pointer:e.pointerId};
      h.setPointerCapture(e.pointerId);
    },true);
    map.addEventListener("pointermove",e=>{
      if(!dragging||dragging.pointer!==e.pointerId)return;
      e.preventDefault();e.stopImmediatePropagation();
      const p=local(map,e.clientX,e.clientY);if(p)onMove(dragging.index,p,false);
    },true);
    const end=e=>{
      if(!dragging || dragging.pointer!==e.pointerId)return;
      e.stopImmediatePropagation();
      const i=dragging.index;dragging=null;ignoreClickUntil=performance.now()+180;
      if(e.type==="pointerup"){const p=local(map,e.clientX,e.clientY);if(p)onMove(i,p,true);}
    };
    map.addEventListener("pointerup",end,true);map.addEventListener("pointercancel",end,true);
    map.addEventListener("click",e=>{if(selected(e)||performance.now()<ignoreClickUntil){e.preventDefault();e.stopImmediatePropagation();}},true);
    map.addEventListener("keydown",e=>{
      const h=selected(e);if(!h)return;
      const offsets={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]},d=offsets[e.key];
      if(!d){if(e.key==="Enter"||e.key===" "){e.preventDefault();e.stopImmediatePropagation();}return;}
      e.preventDefault();e.stopImmediatePropagation();
      const i=Number(h.dataset.vertexIndex),[x,y]=getPoints()[i],xy=new DOMPoint(x,y).matrixTransform(map.getScreenCTM());
      const step=e.shiftKey?12:2,p=local(map,xy.x+d[0]*step,xy.y+d[1]*step);if(p)onMove(i,p,true);
    },true);
    return {render,focusFirst(){group.firstElementChild?.focus({preventScroll:true});}};
  }
  return {attach,local};
})();
