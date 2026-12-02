require('dotenv').config();
const mongoose = require('mongoose');
const app = require('./src/app');
const { assertJwtConfig } = require('./src/shared/config/jwt');

const { startEmbeddingModel } = require('./src/shared/services/embedding.service');

const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI;

async function startServer() {
  try {
    assertJwtConfig(); // refuse to start without valid JWT secrets
    await mongoose.connect(MONGO_URI);
    console.log('Connected to MongoDB');

    app.listen(PORT, () => {
      console.log(`Server listening on port ${PORT}`);
    });
    startEmbeddingModel();
  } catch (error) {
    console.error('Failed to start server:', error.message);
    process.exit(1);
  }
}

startServer();