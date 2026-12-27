/**
 * Make an element.
 *
 * @example h('button', { class: 'big', onclick: save }, 'Save')
 */
function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  Object.entries(attributes).forEach(([name, value]) => {
    if (value === undefined || value === null || value === false) return;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'value') element.value = value;
    else element.setAttribute(name, value === true ? '' : value);
  });
  // Without this class, Homey gives every button a look of its own
  if (tag === 'button' && !element.className.includes('homey-button')) element.classList.add('hy-nostyle');
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** Text in the language of the user. */
const t = (key, tokens) => Homey.__(key, tokens) || key;

/** Fill in the texts of the elements that are already on the page. */
function translatePage(root = document) {
  root.querySelectorAll('[data-text]').forEach((element) => {
    element.textContent = t(element.dataset.text);
  });
  root.querySelectorAll('[data-label]').forEach((element) => {
    element.setAttribute('aria-label', t(element.dataset.label));
    element.title = t(element.dataset.label);
  });
  root.querySelectorAll('[data-placeholder]').forEach((element) => {
    element.placeholder = t(element.dataset.placeholder);
  });
}

/** Homey shows a disabled button by its class. */
function setDisabled(button, isDisabled) {
  button.disabled = isDisabled;
  button.classList.toggle('is-disabled', isDisabled);
}
