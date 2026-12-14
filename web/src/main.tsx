import { createRoot } from 'react-dom/client';
import './styles.css';
import { Admin } from './Admin';
import { ParentForm, ApkPage, StudentApp } from './Public';

const path = window.location.pathname;
const seg = path.split('/').filter(Boolean);
const view =
  seg[0] === 'form' && seg[1] ? <ParentForm token={seg[1]} /> :
  seg[0] === 'apk' && seg[1] ? <ApkPage token={seg[1]} /> :
  seg[0] === 'app' ? <StudentApp /> :
  <Admin />;
createRoot(document.getElementById('root')!).render(view);
