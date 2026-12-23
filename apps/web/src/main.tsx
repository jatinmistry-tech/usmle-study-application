import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Authentication } from './auth';
import { BrowserRouter } from 'react-router-dom';
import './styles.css';
createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><Authentication><App /></Authentication></BrowserRouter></StrictMode>);
