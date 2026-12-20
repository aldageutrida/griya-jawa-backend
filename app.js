require('dotenv').config();
const express = require('express');
const cors = require('cors');
const supabase = require('./config/supabase');
const createModulesRouter = require('./routes/modules');
const createNotificationsRouter = require('./routes/notifications');
const createModuleProfilesRouter = require('./routes/module-profiles');
const createUserProfileRouter = require('./routes/user-profile');

const app = express();

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.json({ message: 'API Griya Jawa III Berjalan!' });
});

app.use('/api', createModulesRouter(supabase));
app.use('/api', createNotificationsRouter(supabase));
app.use(createModuleProfilesRouter(supabase));
app.use(createUserProfileRouter(supabase));

module.exports = app;
