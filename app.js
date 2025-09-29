const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const https = require('https');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());

const tempcodeDir = path.join(__dirname, 'terracodes');
app.use('/pipelinegen/tempcode', express.static(tempcodeDir));
app.get('/pipelinegen/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

if (!fs.existsSync(tempcodeDir)) {
  fs.mkdirSync(tempcodeDir, { recursive: true });
}

// -------------------
// Helper Functions
// -------------------

function parseGitHubRepo(repoURL) {
  let url = repoURL.replace(/\.git$/, '');
  const parts = url.split('/');
  return { owner: parts[parts.length - 2], repo: parts[parts.length - 1] };
}

async function commitFileToGitHub(repoURL, repoFilePath, content, branch = 'master') {
  const { owner, repo } = parseGitHubRepo(repoURL);
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${repoFilePath}`;
  const base64Content = Buffer.from(content).toString('base64');
  const headers = {
    Authorization: `token ${process.env.GITHUB_API_KEY}`,
    'Content-Type': 'application/json'
  };

  let sha;
  try {
    const getResponse = await axios.get(apiUrl, { headers, params: { ref: branch } });
    sha = getResponse.data.sha;
  } catch (error) {
    if (!error.response || error.response.status !== 404) {
      console.error("Error checking file existence on GitHub:", error.message);
      throw error;
    }
  }

  const body = { message: "Add pipeline file", content: base64Content, branch };
  if (sha) body.sha = sha;

  try {
    return await axios.put(apiUrl, body, { headers });
  } catch (err) {
    console.error("Error committing file to GitHub:", err.response ? err.response.data : err.message);
    throw err;
  }
}

async function createJenkinsJob(jobName, repoURL) {
  const jenkinsUrl = process.env.JENKINS_URL;
  const auth = Buffer.from(`${process.env.JENKINS_USER || 'admin'}:${process.env.JENKINS_TOKEN}`).toString('base64');

  const configXml = `
<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job@2.40">
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps@2.92">
    <scm class="hudson.plugins.git.GitSCM" plugin="git@4.7.1">
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>${repoURL}</url>
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
      <branches>
        <hudson.plugins.git.BranchSpec>
          <name>*/master</name>
        </hudson.plugins.git.BranchSpec>
      </branches>
    </scm>
    <scriptPath>Jenkinsfile</scriptPath>
    <lightweight>true</lightweight>
  </definition>
</flow-definition>
`.trim();

  const httpsAgent = new https.Agent({ rejectUnauthorized: false });

  try {
    return await axios.post(`${jenkinsUrl}/createItem?name=${encodeURIComponent(jobName)}`, configXml, {
      headers: {
        'Content-Type': 'application/xml',
        'Authorization': `Basic ${auth}`
      },
      httpsAgent
    });
  } catch (err) {
    console.error("Error creating Jenkins job:", err.response ? err.response.data : err.message);
    throw err;
  }
}

async function triggerJenkinsJob(jobName) {
  const jenkinsUrl = process.env.JENKINS_URL;
  const auth = Buffer.from(`${process.env.JENKINS_USER || 'admin'}:${process.env.JENKINS_TOKEN}`).toString('base64');
  const httpsAgent = new https.Agent({ rejectUnauthorized: false });

  try {
    return await axios.post(`${jenkinsUrl}/job/${encodeURIComponent(jobName)}/build`, {}, {
      headers: { 'Authorization': `Basic ${auth}` },
      httpsAgent
    });
  } catch (err) {
    console.error("Error triggering Jenkins job:", err.response ? err.response.data : err.message);
    throw err;
  }
}

// -------------------
// AI Code Generation Endpoint
// -------------------
app.post('/pipelinegen/chatbot', async (req, res) => {
  const userInput = req.body.message;
  if (!userInput) return res.status(400).json({ error: 'User input is required' });

  console.log('User Input:', userInput);

  const prompt = `
    1. Please create a pipeline with application name ${userInput.appName} and environment is ${userInput.environment},
    2. CI CD tool is ${userInput.cicdTools}, version control system is ${userInput.repoDetails},
    3. repository URL is ${userInput.repoURL}, file repository system is ${userInput.fileRepo},
    4. Technical stack is ${userInput.techStack}, Code analysis tool is ${userInput.qualityTools},
    5. Target environment is ${userInput.targetEnv},
    6. Ensure the generated pipeline code contains stage for Code Checkout, Build, Unit Testing, Code quality Analysis, Upload Artifacts,Deployment,
    7. Comment the steps for Code quality Analysis and Upload Artifacts and add a echo command to display Code Analaysis done and Upload Artifacts done respectively,
    8. if user has provided target environment is AWS EC2 then add steps to copy java-tomcat-maven-example.war file from target folder to tomcat webapp folder under /opt/tomcat/webapp, copy command to be preceded with sudo command
    9. if user has provided environment as DEV, branch should be master branch in code checkout stage
    10. additionalInputs is ${userInput.additionalInputs}.
  `;

  try {
    const requestPayload = {
      model: 'mistral-large-latest',
      messages: [
        { role: 'system', content: 'Generate the pipeline code based on user inputs. Return only the raw code without formatting or language identifiers.' },
        { role: 'user', content: prompt }
      ]
    };

    console.log('Sending request to Mistral API with payload:', JSON.stringify(requestPayload, null, 2));

    const response = await axios.post(
      'https://api.mistral.ai/v1/chat/completions',
      requestPayload,
      {
        headers: {
          Authorization: `Bearer ${process.env.MISTRAL_API_KEY}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        }
      }
    );

    console.log('Mistral API Response Status:', response.status);
    console.log('Mistral API Response Headers:', response.headers);
    console.log('Mistral API Response Data:', JSON.stringify(response.data, null, 2));

    if (response.data && response.data.choices && response.data.choices.length > 0) {
      let generatedCode = response.data.choices[0].message.content;

      const codeMatch = generatedCode.match(/```[a-zA-Z]*\s*([\s\S]*?)```/);
      if (codeMatch) {
        generatedCode = codeMatch[1].trim();
      }

      const filePath = path.join(tempcodeDir, 'pipelinecode.txt');
      fs.writeFile(filePath, generatedCode, (err) => {
        if (err) {
          console.error('Error saving file:', err);
          return res.status(500).json({ error: 'Error saving file' });
        }
        console.log('File saved successfully at:', filePath);
        res.json({ response: generatedCode });
      });
    } else {
      console.error('Unexpected response structure:', response.data);
      throw new Error('Unexpected response structure from Mistral API');
    }
  } catch (error) {
    console.error('Error generating response from Mistral API:', error.message);
    if (error.response) {
      console.error('Error Response Status:', error.response.status);
      console.error('Error Response Headers:', error.response.headers);
      console.error('Error Response Data:', JSON.stringify(error.response.data, null, 2));
    } else {
      console.error('Error Object:', error);
    }
    res.status(500).json({ error: 'Error generating response from Mistral API' });
  }
});

// -------------------
// Pipeline Creation Endpoint
// -------------------
app.post('/pipelinegen/create-pipeline', async (req, res) => {
  const { userInputs } = req.body;
  if (!userInputs) return res.status(400).json({ error: 'User inputs are required' });

  const codeFilePath = path.join(tempcodeDir, 'pipelinecode.txt');
  let pipelineCode;
  try {
    pipelineCode = fs.readFileSync(codeFilePath, 'utf-8');
  } catch (err) {
    console.error('Error reading pipeline code file:', err);
    return res.status(500).json({ error: 'Error reading pipeline code file' });
  }

  if (userInputs.cicdTools.toLowerCase() === 'jenkins') {
    try {
      await commitFileToGitHub(userInputs.repoURL, 'Jenkinsfile', pipelineCode, 'master');
      await createJenkinsJob(`${userInputs.appName}_${userInputs.environment}`, userInputs.repoURL);
      await triggerJenkinsJob(`${userInputs.appName}_${userInputs.environment}`);
      res.json({ message: 'Jenkins pipeline created and triggered successfully.' });
    } catch (err) {
      console.error('Error creating Jenkins pipeline:', err);
      res.status(500).json({ error: 'Error creating Jenkins pipeline.' });
    }
  } else if (userInputs.cicdTools.toLowerCase().includes('github actions')) {
    try {
      await commitFileToGitHub(userInputs.repoURL, 'pipeline.yml', pipelineCode, 'master');
      res.json({ message: 'GitHub Actions pipeline created successfully.' });
    } catch (err) {
      console.error('Error creating GitHub Actions pipeline:', err);
      res.status(500).json({ error: 'Error creating GitHub Actions pipeline.' });
    }
  } else {
    res.status(400).json({ error: 'Unsupported CICD tool for pipeline creation.' });
  }
});

// -------------------
// Start the Server
// -------------------
const PORT = 3003;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
